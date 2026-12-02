import { createPrisma, type Db } from "@adapter/db";
import { decryptSecret, parseKeyRing } from "@adapter/shared/crypto";
import type { AuthenticationState } from "baileys";
import { EventEmitter } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import pino from "pino";
import { afterAll, afterEach, beforeAll, describe, expect, it, inject, vi } from "vitest";
import { loadAuthStore } from "../src/whatsapp/auth-store";
import { createBaileysProvider } from "../src/whatsapp/provider";
import { silenceConsole, WhatsAppSessions, type Socket } from "../src/whatsapp/sessions";

const ring = parseKeyRing(`v1:${randomBytes(32).toString("base64")}`);
const log = pino({ level: "silent" });
let db: Db;
beforeAll(() => {
  db = createPrisma({ connectionString: inject("databaseUrl"), maxConnections: 3 });
});
afterEach(async () => {
  await db.whatsAppSession.deleteMany();
});
afterAll(async () => {
  await db.$disconnect();
});

function fakeSocket(auth?: AuthenticationState) {
  const socket = {
    auth,
    ev: new EventEmitter(),
    ws: new EventEmitter(),
    user: { id: "5511900000000:1@s.whatsapp.net" },
    logout: vi.fn(async () => undefined),
    end: vi.fn(),
    onWhatsApp: vi.fn(async (): Promise<{ jid: string; exists: boolean }[] | undefined> => [{ jid: "551180000000@s.whatsapp.net", exists: true }]),
    sendMessage: vi.fn(async (_jid: string, _content: unknown, opts: { messageId: string }) => {
      socket.ws.emit("CB:ack,class:message", { attrs: { id: opts.messageId } });
    }),
  };
  return socket;
}
const asSocket = (s: ReturnType<typeof fakeSocket>) => s as unknown as Socket;

async function setup(workerId: string = randomUUID(), tenantId?: string) {
  if (!tenantId) {
    tenantId = (await db.tenant.create({ data: { name: "Loja Fixture", slug: `wa-${randomUUID()}` } })).id;
    await db.whatsAppSession.create({ data: { tenantId, wanted: true, status: "CONNECTING" } });
  }
  const id = tenantId;
  const sockets: ReturnType<typeof fakeSocket>[] = [];
  const manager = new WhatsAppSessions({
    db,
    ring,
    workerId,
    log,
    open: (auth) => {
      sockets.push(fakeSocket(auth));
      return asSocket(sockets.at(-1)!);
    },
  });
  const row = () => db.whatsAppSession.findUniqueOrThrow({ where: { tenantId: id } });
  const keys = () => db.whatsAppAuthKey.count({ where: { tenantId: id } });
  const close = (code: number) => sockets.at(-1)!.ev.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: code } } } });
  return { tenantId: id, manager, sockets, row, keys, close };
}

describe("conexões do WhatsApp", () => {
  it("QR cifrado, conexão aberta e reinício após leitura", async () => {
    const t = await setup();
    await t.manager.tick();
    t.sockets[0]!.ev.emit("connection.update", { qr: "segredo-do-qr" });
    await vi.waitFor(async () => expect((await t.row()).status).toBe("QR"));
    const qr = await t.row();
    expect(qr.qrEnc).not.toContain("segredo");
    expect(decryptSecret(ring, qr.qrEnc!, `wa-qr:${t.tenantId}`)).toBe("segredo-do-qr");

    t.sockets[0]!.ev.emit("creds.update", { me: { id: "5511900000000:1@s.whatsapp.net" } });
    t.close(515);
    await vi.waitFor(async () => {
      await t.manager.tick();
      expect(t.sockets).toHaveLength(2);
    });
    expect(t.sockets[1]!.auth!.creds.me?.id).toBe("5511900000000:1@s.whatsapp.net");
    t.sockets[1]!.ev.emit("connection.update", { connection: "open" });
    expect(t.manager.connected().map((c) => c.tenantId)).toEqual([t.tenantId]);
    await vi.waitFor(async () => expect(await t.row()).toMatchObject({ status: "CONNECTED", phone: "+5511900000000", qrEnc: null }));
    // Evento atrasado do socket antigo não derruba o novo.
    t.sockets[0]!.ev.emit("connection.update", { connection: "close" });
    expect(t.manager.connected()).toHaveLength(1);
  });

  it.each([
    [401, true],
    [500, true],
    [403, true],
    [440, false],
    [408, true],
  ])("código %i encerra sem tentar de novo (apaga chaves: %s)", async (code, erased) => {
    const t = await setup();
    await t.manager.tick();
    t.sockets[0]!.ev.emit("creds.update", { registered: false });
    await vi.waitFor(async () => expect(await t.keys()).toBe(1));
    t.close(code);
    await vi.waitFor(async () => expect(await t.row()).toMatchObject({ wanted: false, status: "DISCONNECTED", lockedBy: null }));
    expect(await t.keys()).toBe(erased ? 0 : 1);
    await t.manager.tick();
    expect(t.sockets).toHaveLength(1);
  });

  it("queda de rede: mantém a sessão e espera antes de tentar de novo", async () => {
    const t = await setup();
    await t.manager.tick();
    t.sockets[0]!.ev.emit("connection.update", { connection: "open" });
    t.close(428);
    expect(t.manager.connected()).toHaveLength(0);
    await vi.waitFor(async () => expect((await t.row()).lastError).toContain("428"));
    await t.manager.tick();
    expect(t.sockets).toHaveLength(1);
    expect((await t.row()).wanted).toBe(true);
  });

  it("dois workers: só um conecta; ao parar, o outro assume", async () => {
    const a = await setup("w-a");
    const b = await setup("w-b", a.tenantId);
    await a.manager.tick();
    await b.manager.tick();
    expect([a.sockets.length, b.sockets.length]).toEqual([1, 0]);
    await a.manager.stop();
    expect(a.sockets[0]!.end).toHaveBeenCalled();
    expect(a.sockets[0]!.logout).not.toHaveBeenCalled();
    await b.manager.tick();
    expect(b.sockets).toHaveLength(1);
  });

  it("lease perdido solta a conexão local", async () => {
    const t = await setup();
    await t.manager.tick();
    t.sockets[0]!.ev.emit("connection.update", { connection: "open" });
    await db.whatsAppSession.update({ where: { tenantId: t.tenantId }, data: { lockedBy: "outro", lockedUntil: new Date(Date.now() + 60_000) } });
    await t.manager.tick();
    expect(t.sockets[0]!.end).toHaveBeenCalled();
    expect(t.manager.connected()).toHaveLength(0);
  });

  it("desconectar: encerra no WhatsApp, apaga as chaves e ignora gravação atrasada", async () => {
    const t = await setup();
    await t.manager.tick();
    t.sockets[0]!.ev.emit("creds.update", { registered: true });
    await vi.waitFor(async () => expect(await t.keys()).toBe(1));
    await db.whatsAppSession.update({ where: { tenantId: t.tenantId }, data: { wanted: false } });
    await t.manager.tick();
    expect(t.sockets[0]!.logout).toHaveBeenCalled();
    await t.sockets[0]!.auth!.keys.set({ "pre-key": { "1": { public: Buffer.from("a"), private: Buffer.from("b") } } });
    expect(await t.keys()).toBe(0);
    expect(await t.row()).toMatchObject({ status: "DISCONNECTED", phone: null, lockedBy: null });
  });
});

describe("chaves da sessão", () => {
  it("ida e volta cifrada, por organização", async () => {
    const t = await setup();
    const store = await loadAuthStore(db, ring, t.tenantId);
    const pair = { public: Buffer.from("publica"), private: Buffer.from("privada") };
    await store.state.keys.set({ "pre-key": { "7": pair } });
    await store.saveCreds();
    const rows = await db.whatsAppAuthKey.findMany({ where: { tenantId: t.tenantId } });
    expect(JSON.stringify(rows)).not.toContain(Buffer.from("privada").toString("base64"));
    const again = await loadAuthStore(db, ring, t.tenantId);
    expect(again.state.creds.registrationId).toBe(store.state.creds.registrationId);
    const got = await again.state.keys.get("pre-key", ["7", "8"]);
    expect(Buffer.from(got["7"]!.private).toString()).toBe("privada");
    expect(got["8"]).toBeUndefined();
    await again.state.keys.set({ "pre-key": { "7": null } });
    expect(await again.state.keys.get("pre-key", ["7"])).toEqual({});
  });
});

describe("envio", () => {
  const msg = { to: "+5511980000000", text: "oi", idempotencyKey: "k" };
  const send = (s: ReturnType<typeof fakeSocket>, connected = true) => createBaileysProvider(asSocket(s), () => connected, 30).sendText(msg);

  it("aceita só com confirmação do servidor e usa o endereço devolvido", async () => {
    const s = fakeSocket();
    const r = await send(s);
    expect(r.status).toBe("accepted");
    expect(s.sendMessage.mock.calls[0]![0]).toBe("551180000000@s.whatsapp.net");
    expect(s.sendMessage.mock.calls[0]![2]).toEqual({ messageId: r.providerMessageId });
    expect(s.ws.listenerCount("CB:ack,class:message")).toBe(0);
  });

  it("classifica falhas", async () => {
    await expect(send(fakeSocket(), false)).rejects.toMatchObject({ kind: "retryable" });
    const unknown = fakeSocket();
    unknown.onWhatsApp.mockResolvedValue(undefined);
    await expect(send(unknown)).rejects.toMatchObject({ kind: "retryable" });
    const none = fakeSocket();
    none.onWhatsApp.mockResolvedValue([]);
    await expect(send(none)).rejects.toMatchObject({ kind: "permanent", code: "NOT_ON_WHATSAPP" });
    expect(none.sendMessage).not.toHaveBeenCalled();
    const silent = fakeSocket();
    silent.sendMessage.mockResolvedValue(undefined);
    await expect(send(silent)).rejects.toMatchObject({ kind: "ambiguous" });
    const broken = fakeSocket();
    broken.sendMessage.mockRejectedValue(new Error("caiu"));
    await expect(send(broken)).rejects.toMatchObject({ kind: "ambiguous" });
    const refused = fakeSocket();
    refused.sendMessage.mockImplementation(async (_j, _c, o) => {
      refused.ws.emit("CB:ack,class:message", { attrs: { id: o.messageId, error: "463" } });
    });
    await expect(send(refused)).rejects.toMatchObject({ kind: "permanent", code: "REJECTED_463" });
  });
});

it("silenceConsole não deixa objetos (chaves) chegarem ao log", () => {
  const saved = { ...console };
  const out = vi.fn();
  Object.assign(console, { log: out, info: out, warn: out, debug: out, error: out });
  try {
    silenceConsole();
    // eslint-disable-next-line no-console
    console.info("Closing session:", { chave: "x" });
    console.warn("Session already closed", { chave: "x" });
    console.error({ chave: "x" });
    console.error("erro", { chave: "x" });
    expect(out.mock.calls).toEqual([["erro"]]);
  } finally {
    Object.assign(console, saved);
  }
});
