import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, it } from "vitest";
import { App } from "../app/App";
import { createQueryClient, Providers } from "../app/providers";
import { api, me } from "./fixtures";
import { server } from "./setup";

const legal = { companyName: "Empresa de Teste Ltda", document: "00.000.000/0000-00", contactEmail: "privacidade@exemplo.test" };
const info = (signupEnabled: boolean, withLegal = true) => http.get(api("/public/info"), () => HttpResponse.json({ signupEnabled, termsVersion: "2026-12-11", legal: withLegal ? legal : null }));

function open(path: string) {
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <Providers client={createQueryClient()}>
        <App />
      </Providers>
    </MemoryRouter>,
  );
  return { user: userEvent.setup(), unmount: view.unmount };
}

beforeEach(() => {
  server.use(http.get(api("/auth/me"), () => HttpResponse.json({ error: { code: "UNAUTHORIZED", message: "x" } }, { status: 401 })));
});

it("cria a conta só com o aceite dos termos e envia a versão lida", async () => {
  let sent: unknown = null;
  server.use(
    info(true),
    http.post(api("/signup"), async ({ request }) => {
      sent = await request.json();
      return HttpResponse.json(me("OWNER"), { status: 201 });
    }),
  );
  const { user } = open("/cadastro");
  await user.type(await screen.findByLabelText(/^Nome da empresa/), "Loja Nova");
  await user.type(screen.getByLabelText(/^Seu nome/), "Pessoa Nova");
  await user.type(screen.getByLabelText(/^E-mail/), "nova@exemplo.test");
  await user.type(screen.getByLabelText(/^Crie uma senha/), "senha-forte-nova-1");
  await user.type(screen.getByLabelText(/^Repita a senha/), "senha-forte-nova-1");
  await user.click(screen.getByRole("button", { name: "Criar conta" }));
  expect(await screen.findByText("Para criar a conta, aceite os termos e a política.")).toBeVisible();
  expect(sent).toBeNull();
  await user.click(screen.getByRole("checkbox"));
  await user.click(screen.getByRole("button", { name: "Criar conta" }));
  await waitFor(() => expect(screen.queryByLabelText(/^Nome da empresa/)).toBeNull());
  expect(sent).toEqual({ company: "Loja Nova", name: "Pessoa Nova", email: "nova@exemplo.test", password: "senha-forte-nova-1", acceptTerms: true, termsVersion: "2026-12-11" });
});

it("cadastro fechado: explica e não mostra o formulário", async () => {
  server.use(info(false));
  open("/cadastro");
  expect(await screen.findByText(/cadastro de novas empresas está fechado/)).toBeVisible();
  expect(screen.queryByLabelText(/^Nome da empresa/)).toBeNull();
});

it("apresentação é pública e só oferece cadastro quando está aberto", async () => {
  server.use(info(false));
  const first = open("/apresentacao");
  expect(await screen.findByRole("heading", { level: 1, name: /Do pedido à etiqueta impressa/ })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Criar conta da empresa" })).toBeNull();
  first.unmount();
  server.use(info(true));
  open("/apresentacao");
  expect(await screen.findByRole("link", { name: "Criar conta da empresa" })).toHaveAttribute("href", "/cadastro");
});

it("login mostra Criar conta só com o cadastro aberto", async () => {
  server.use(info(true));
  open("/login");
  expect(await screen.findByRole("link", { name: "Criar conta" })).toHaveAttribute("href", "/cadastro");
});

it("termos mostram a empresa responsável; sem ela, avisam em vez de inventar", async () => {
  server.use(info(true));
  const first = open("/termos");
  expect(await screen.findByText(/Empresa de Teste Ltda, inscrita no CNPJ 00.000.000\/0000-00/)).toBeVisible();
  expect(screen.getByText(/Versão em vigor desde 11\/12\/2026/)).toBeVisible();
  first.unmount();
  server.use(info(true, false));
  open("/privacidade");
  expect(await screen.findByText("Os dados da empresa responsável ainda não foram publicados.")).toBeVisible();
});
