import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { expect, it } from "vitest";
import { App } from "../app/App";
import { createQueryClient, Providers } from "../app/providers";
import { api, signedIn } from "./fixtures";
import { server } from "./setup";

function open(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Providers client={createQueryClient()}>
        <App />
      </Providers>
    </MemoryRouter>,
  );
  return userEvent.setup();
}

it("troca a senha e mostra o erro do servidor sem sair da conta", async () => {
  signedIn();
  const bodies: unknown[] = [];
  server.use(
    http.post(api("/auth/password"), async ({ request }) => {
      bodies.push(await request.json());
      return bodies.length === 1 ? HttpResponse.json({ error: { code: "BAD_REQUEST", message: "Senha atual incorreta" } }, { status: 400 }) : new HttpResponse(null, { status: 204 });
    }),
  );
  const user = open("/conta");
  await user.type(await screen.findByLabelText(/^Senha atual/), "senha-antiga-1");
  await user.type(screen.getByLabelText(/^Nova senha/), "senha-nova-forte-2");
  await user.type(screen.getByLabelText(/^Repita a nova senha/), "diferente-diferente");
  const save = screen.getByRole("button", { name: "Salvar nova senha" });
  await user.click(save);
  expect(await screen.findByText("As senhas não conferem.")).toBeVisible();
  await user.clear(screen.getByLabelText(/^Repita a nova senha/));
  await user.type(screen.getByLabelText(/^Repita a nova senha/), "senha-nova-forte-2");
  await user.click(save);
  expect(await screen.findByText(/Senha atual incorreta/)).toBeVisible();
  await user.click(save);
  expect(await screen.findByText("Senha alterada.")).toBeVisible();
  expect(bodies[1]).toEqual({ currentPassword: "senha-antiga-1", newPassword: "senha-nova-forte-2" });
});

it("o link de nova senha some do endereço e não vai na URL da chamada", async () => {
  server.use(http.get(api("/auth/me"), () => HttpResponse.json({ error: { code: "UNAUTHORIZED", message: "x" } }, { status: 401 })));
  let sent: { url: string; body: unknown } | null = null;
  server.use(
    http.post(api("/auth/password-reset"), async ({ request }) => {
      sent = { url: request.url, body: await request.json() };
      return new HttpResponse(null, { status: 204 });
    }),
  );
  window.history.replaceState(null, "", "/nova-senha#token=segredo-do-link");
  const user = open("/nova-senha");
  await user.type(await screen.findByLabelText(/^Nova senha/), "senha-nova-forte-2");
  await user.type(screen.getByLabelText(/^Repita a nova senha/), "senha-nova-forte-2");
  expect(window.location.hash).toBe("");
  await user.click(screen.getByRole("button", { name: "Salvar nova senha" }));
  expect(await screen.findByText("Senha salva. Entre com ela.")).toBeVisible();
  expect(sent).toEqual({ url: expect.not.stringContaining("segredo"), body: { token: "segredo-do-link", newPassword: "senha-nova-forte-2" } });
});
