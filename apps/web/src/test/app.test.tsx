import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { App } from "../app/App";
import { createQueryClient, Providers } from "../app/providers";
import { account, api, batch, me, shipment, signedIn } from "./fixtures";
import { server } from "./setup";

function open(path: string) {
  const user = userEvent.setup();
  const client = createQueryClient();
  client.setDefaultOptions({ queries: { retry: false } });
  render(
    <MemoryRouter initialEntries={[path]}>
      <Providers client={client}>
        <App />
      </Providers>
    </MemoryRouter>,
  );
  return user;
}

const TOTALS = { eligible: 3, waiting: 1, reserved: 0, generated: 0, failed: 0, invalidated: 0, notApplicable: 0, printConfirmed: 0, batchesToday: 0 };

/** Fila de 3 envios em 2 páginas. */
function queue() {
  const listed: URL[] = [];
  server.use(
    http.get(api("/shipments/summary"), () => HttpResponse.json(TOTALS)),
    http.get(api("/shipments"), ({ request }) => {
      const url = new URL(request.url);
      listed.push(url);
      return HttpResponse.json(url.searchParams.get("cursor") ? { items: [shipment(3)], nextCursor: null } : { items: [shipment(1), shipment(2)], nextCursor: "c2" });
    }),
    http.get(api("/batches/:id"), () => HttpResponse.json(batch())),
    http.get(api("/deliveries"), () => HttpResponse.json({ items: [], nextCursor: null })),
  );
  return listed;
}

interface Posted {
  key: string | null;
  body: { accountId: string; shipmentIds?: string[] };
}
function capturePosts(reply: (n: number) => Response) {
  const posts: Posted[] = [];
  server.use(
    http.post(api("/batches"), async ({ request }) => {
      posts.push({ key: request.headers.get("Idempotency-Key"), body: (await request.json()) as Posted["body"] });
      return reply(posts.length) as never;
    }),
  );
  return posts;
}
const accepted = () => HttpResponse.json({ batchId: "b1", created: true, queued: true }, { status: 202 });
const dialogButton = async (user: ReturnType<typeof userEvent.setup>, name: string) => user.click(within(await screen.findByRole("dialog")).getByRole("button", { name }));

describe("acesso", () => {
  it("login valida os campos, mostra a recusa do servidor e depois entra", async () => {
    let ok = false;
    server.use(
      http.get(api("/auth/me"), () => HttpResponse.json({ error: { code: "UNAUTHENTICATED", message: "Sem sessão" } }, { status: 401 })),
      http.post(api("/auth/login"), () => (ok ? HttpResponse.json(me()) : HttpResponse.json({ error: { code: "INVALID", message: "E-mail ou senha incorretos" } }, { status: 401 }))),
      http.get(api("/accounts"), () => HttpResponse.json({ items: [], integrationConfigured: true })),
      http.get(api("/recipients"), () => HttpResponse.json({ items: [] })),
      http.get(api("/schedules"), () => HttpResponse.json({ items: [] })),
    );
    const user = open("/");
    await user.click(await screen.findByRole("button", { name: "Entrar" }));
    expect(await screen.findByText("Informe um e-mail válido.")).toBeInTheDocument();

    await user.type(screen.getByLabelText("E-mail"), "pessoa@exemplo.test");
    await user.type(screen.getByLabelText("Senha"), "senha-de-teste");
    await user.click(screen.getByRole("button", { name: "Mostrar senha" }));
    expect(screen.getByLabelText("Senha")).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: "Entrar" }));
    expect(await screen.findByText("E-mail ou senha incorretos")).toBeInTheDocument();

    ok = true;
    await user.type(screen.getByLabelText("Senha"), "senha-de-teste");
    await user.click(screen.getByRole("button", { name: "Entrar" }));
    // Sem conta conectada: passos iniciais.
    expect(await screen.findByRole("link", { name: "Conectar conta" })).toHaveAttribute("href", "/integracoes");
  });

  it("Consulta não vê o menu de expedição nem consulta a fila pelo endereço direto", async () => {
    signedIn("VIEWER");
    open("/expedicao"); // sem handlers de /shipments: qualquer chamada falharia o teste
    expect(await screen.findByText("Acesso não permitido")).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Navegação principal" });
    expect(within(nav).queryByRole("link", { name: "Expedição" })).not.toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Pedidos" })).toBeInTheDocument();
  });

  it("endereço antigo mantém o retorno do OAuth", async () => {
    signedIn();
    open("/contas?resultado=autorizacao_negada");
    expect(await screen.findByText("A autorização foi cancelada no Mercado Livre.")).toBeInTheDocument();
  });

  it("trocar de organização não mostra dados da anterior", async () => {
    let tenant = "t1";
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    signedIn();
    server.use(
      http.get(api("/orders"), async () => {
        if (tenant === "t2") await gate;
        return HttpResponse.json({ items: [{ ...order, externalId: `pedido-${tenant}` }], nextCursor: null });
      }),
      http.post(api("/auth/tenant"), () => {
        tenant = "t2";
        return HttpResponse.json(me("OWNER", "t2"));
      }),
    );
    const user = open("/pedidos");
    expect(await screen.findByText("pedido-t1")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Organização ativa"), "t2");
    await waitFor(() => expect(screen.queryByText("pedido-t1")).not.toBeInTheDocument());
    release();
    expect(await screen.findByText("pedido-t2")).toBeInTheDocument();
  });
});

const order = {
  id: "o1",
  accountId: "a1",
  externalId: "701",
  packId: null,
  status: "paid",
  paymentStatus: "approved",
  currency: "BRL",
  totalAmount: "10.00",
  dateCreated: "2026-11-01T10:00:00Z",
  dateUpdated: null,
  cancelledAt: null,
  items: [],
  shipments: [],
};

describe("expedição", () => {
  it("cabeçalho seleciona só a página; a seleção continua ao mudar de página e gera um único lote", async () => {
    signedIn("OPERATOR");
    queue();
    const posts = capturePosts(accepted);
    const user = open("/expedicao");
    const header = await screen.findByRole("checkbox", { name: "Selecionar os envios desta página" });
    await user.click(screen.getByRole("checkbox", { name: "Selecionar envio 90001" }));
    expect(header).toBePartiallyChecked();
    // A linha não é remontada: o foco do teclado continua na caixa marcada.
    expect(screen.getByRole("checkbox", { name: "Selecionar envio 90001" })).toHaveFocus();
    await user.click(header);
    // Dois pedidos do mesmo pacote contam um envio só.
    expect(screen.getByText("2 envios selecionados").parentElement).toHaveTextContent("2 envios selecionados, 3 pedidos, 3 unidades");

    await user.click(screen.getByRole("button", { name: "Próxima" }));
    await user.click(await screen.findByRole("checkbox", { name: "Selecionar envio 90003" }));
    expect(screen.getByText("3 envios selecionados")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Gerar lote PDF" }));
    await dialogButton(user, "Gerar lote");
    expect(await screen.findByRole("heading", { name: /Lote 7/ })).toBeInTheDocument();
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toEqual({ accountId: "a1", shipmentIds: ["s1", "s2", "s3"] });
    expect(posts[0]!.key).toBeTruthy();
  });

  it("todos os disponíveis é uma operação do servidor, sem lista de envios", async () => {
    signedIn();
    queue();
    const posts = capturePosts(accepted);
    const user = open("/expedicao");
    await user.click(await screen.findByRole("button", { name: "Gerar lote com todos (3)" }));
    await dialogButton(user, "Gerar lote");
    await waitFor(() => expect(posts[0]?.body).toEqual({ accountId: "a1" }));
  });

  it("sem resposta do servidor, repetir usa a mesma chave", async () => {
    signedIn();
    queue();
    const posts = capturePosts((n) => (n === 1 ? (HttpResponse.error() as Response) : accepted()));
    const user = open("/expedicao");
    await user.click(await screen.findByRole("checkbox", { name: "Selecionar envio 90001" }));
    await user.click(screen.getByRole("button", { name: "Gerar lote PDF" }));
    await dialogButton(user, "Gerar lote");
    expect(await screen.findByText(/não haverá duplicidade/)).toBeInTheDocument();
    await dialogButton(user, "Gerar lote");
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.key).toBe(posts[0]!.key);
  });

  it("conflito atualiza a fila, explica e desfaz a seleção", async () => {
    signedIn();
    const listed = queue();
    capturePosts(() => HttpResponse.json({ error: { code: "NOT_ELIGIBLE", message: "Envio já reservado" } }, { status: 409 }));
    const user = open("/expedicao");
    await user.click(await screen.findByRole("checkbox", { name: "Selecionar envio 90001" }));
    const before = listed.length;
    await user.click(screen.getByRole("button", { name: "Gerar lote PDF" }));
    await dialogButton(user, "Gerar lote");
    expect(await screen.findByText(/Envio já reservado.*fila foi atualizada/)).toBeInTheDocument();
    expect(screen.queryByText("1 envio selecionado")).not.toBeInTheDocument();
    expect(listed.length).toBeGreaterThan(before);
  });

  it("duplo clique em gerar cria um lote só", async () => {
    signedIn();
    queue();
    const posts = capturePosts(accepted);
    const user = open("/expedicao");
    await user.click(await screen.findByRole("checkbox", { name: "Selecionar envio 90001" }));
    await user.click(screen.getByRole("button", { name: "Gerar lote PDF" }));
    await user.dblClick(within(await screen.findByRole("dialog")).getByRole("button", { name: "Gerar lote" }));
    await screen.findByRole("heading", { name: /Lote 7/ });
    expect(posts).toHaveLength(1);
  });

  it("envio não disponível não pode ser selecionado", async () => {
    signedIn();
    queue();
    server.use(http.get(api("/shipments"), () => HttpResponse.json({ items: [{ ...shipment(1), labelState: "RESERVED" }], nextCursor: null })));
    open("/expedicao");
    expect(await screen.findByRole("checkbox", { name: "Selecionar envio 90001" })).toBeDisabled();
  });
});

describe("lotes", () => {
  const show = (b: ReturnType<typeof batch>) => {
    signedIn("OPERATOR");
    server.use(
      http.get(api("/batches/:id"), () => HttpResponse.json(b)),
      http.get(api("/deliveries"), () => HttpResponse.json({ items: [], nextCursor: null })),
    );
    return open("/lotes/b1");
  };

  it("lote parcial pede confirmação antes de baixar e permite tentar os pendentes", async () => {
    const user = show(batch({ status: "PARTIAL", counts: { pending: 0, generated: 1, failed: 1, invalidated: 0 } }));
    await user.click(await screen.findByRole("button", { name: "Baixar Etiquetas (PDF)" }));
    expect(await screen.findByRole("dialog", { name: "Baixar arquivo de lote parcial" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tentar pendentes novamente", hidden: true })).toBeInTheDocument();
  });

  it("lote invalidado não pode ser baixado, enviado nem confirmado", async () => {
    show(batch({ status: "INVALIDATED" }));
    expect(await screen.findByText(/Este lote foi invalidado/)).toBeInTheDocument();
    for (const name of ["Enviar pelo WhatsApp", "Confirmar impressão", "Reimprimir"]) expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Baixar/ })).not.toBeInTheDocument();
  });

  it("arquivo expirado explica o motivo e oferece reimpressão", async () => {
    show(batch({ files: [{ ...batch().files[0]!, available: false, canDownload: false }] }));
    expect(await screen.findByText("Arquivos expirados")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reimprimir" })).toBeInTheDocument();
  });

  it("envio pelo WhatsApp só lista destinatários verificados", async () => {
    const sent: unknown[] = [];
    const user = show(batch());
    const r = { phoneE164: "+5511900000000", canReceiveReports: true, canReceiveLabels: false, verifiedAt: null, consentNote: null };
    server.use(
      http.get(api("/recipients"), () => HttpResponse.json({ items: [{ ...r, id: "r1", name: "Verificada", status: "VERIFIED" }, { ...r, id: "r2", name: "Pendente", status: "PENDING_VERIFICATION" }] })),
      http.post(api("/batches/b1/send"), async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json({ queued: 1 }, { status: 202 });
      }),
    );
    await user.click(await screen.findByRole("button", { name: "Enviar pelo WhatsApp" }));
    await user.click(await screen.findByRole("checkbox", { name: /Verificada/ }));
    expect(screen.queryByText(/Pendente/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Enviar para 1" }));
    expect(await screen.findByText("Mensagens na fila de envio.")).toBeInTheDocument();
    expect(sent).toEqual([{ recipientIds: ["r1"], acknowledgeReview: false }]);
  });
});

describe("estados", () => {
  it("erro de carregamento é diferente de vazio e permite tentar de novo", async () => {
    signedIn();
    let fail = true;
    server.use(http.get(api("/batches"), () => (fail ? HttpResponse.json({ error: { code: "INTERNAL", message: "Falha interna", requestId: "req-9" } }, { status: 500 }) : HttpResponse.json({ items: [], nextCursor: null }))));
    const user = open("/lotes");
    expect(await screen.findByText("Código para suporte: req-9")).toBeInTheDocument();
    expect(screen.queryByText("Nenhum lote gerado")).not.toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(await screen.findByText("Nenhum lote gerado")).toBeInTheDocument();
  });

  it("ativar agendamento pede confirmação e só altera a situação", async () => {
    signedIn();
    const patches: unknown[] = [];
    server.use(
      http.get(api("/recipients"), () => HttpResponse.json({ items: [] })),
      http.get(api("/schedules"), () =>
        HttpResponse.json({
          items: [{ id: "g1", name: "Manhã", accountId: null, times: ["08:00"], weekdays: [1, 2, 3, 4, 5], generateLabels: true, sendDocuments: false, sendWhenEmpty: false, enabled: false, activeSince: null, recipientIds: [], nextRunAt: null, lastRun: null }],
        }),
      ),
      http.patch(api("/schedules/g1"), async ({ request }) => {
        patches.push(await request.json());
        return HttpResponse.json({});
      }),
    );
    const user = open("/agendamentos");
    expect(await screen.findByText("Segunda a sexta às 08:00, horário de Brasília.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ativar" }));
    await dialogButton(user, "Ativar");
    await waitFor(() => expect(patches).toEqual([{ enabled: true }]));
  });

  it("filtros dos pedidos vão para o servidor com a busca atrasada", async () => {
    signedIn();
    const urls: URL[] = [];
    server.use(
      http.get(api("/accounts"), () => HttpResponse.json({ items: [account()], integrationConfigured: true })),
      http.get(api("/orders"), ({ request }) => {
        urls.push(new URL(request.url));
        return HttpResponse.json({ items: [], nextCursor: null });
      }),
    );
    const user = open("/pedidos");
    await user.type(await screen.findByLabelText("Buscar"), "SKU-1");
    await user.selectOptions(screen.getByLabelText("Logística"), "full");
    await waitFor(() => expect(urls.at(-1)!.searchParams.get("q")).toBe("SKU-1"));
    expect(urls.at(-1)!.searchParams.get("logistic")).toBe("full");
    // Letra a letra não gera uma consulta por tecla.
    expect(urls.filter((u) => u.searchParams.has("q")).length).toBe(1);
    expect(await screen.findByText("Nenhum pedido encontrado")).toBeInTheDocument();
  });
});
