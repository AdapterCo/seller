import type { Db, Prisma } from "@adapter/db";
import { encryptSecret, type KeyRing } from "@adapter/shared/crypto";
import type { WhatsAppProvider } from "@adapter/whatsapp";
import makeWASocket, { Browsers, DisconnectReason, isJidBroadcast, isJidGroup, isJidNewsletter, type AuthenticationState, type WASocket } from "baileys";
import pino from "pino";
import { loadAuthStore, type AuthStore } from "./auth-store";
import { createBaileysProvider } from "./provider";

type AckListener = (node: { attrs: Record<string, string> }) => void;

/** Parte do socket usada aqui (permite simular nos testes). */
export type Socket = Pick<WASocket, "ev" | "user" | "onWhatsApp" | "sendMessage" | "logout" | "end"> & {
  ws: { on(event: string, fn: AckListener): unknown; off(event: string, fn: AckListener): unknown };
};

export function openSocket(auth: AuthenticationState): Socket {
  return makeWASocket({
    auth,
    // Nunca registrar: os logs do Baileys contêm chaves e mensagens.
    logger: pino({ level: "silent" }),
    browser: Browsers.ubuntu("Adapter Seller"),
    // Só envio: não baixa histórico, não aparece online e ignora grupos, status e canais.
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
    markOnlineOnConnect: false,
    shouldIgnoreJid: (jid) => !!(isJidGroup(jid) || isJidBroadcast(jid) || isJidNewsletter(jid)),
  }) as unknown as Socket;
}

/** A libsignal imprime chaves de sessão (objetos) no console. O worker registra só com pino. */
export function silenceConsole(): void {
  const error = console.error.bind(console);
  const none = () => undefined;
  Object.assign(console, { log: none, info: none, warn: none, debug: none });
  console.error = (first: unknown) => {
    if (typeof first === "string") error(first);
  };
}

const LEASE_MS = 60_000;
const QR_TTL_MS = 60_000;
const MAX_BACKOFF_MS = 5 * 60_000;

interface Entry {
  socket: Socket;
  store: AuthStore;
  connected: boolean;
  closing: boolean;
}

interface Deps {
  db: Db;
  ring: KeyRing;
  workerId: string;
  log: Pick<pino.Logger, "info" | "warn" | "error">;
  open?: (auth: AuthenticationState) => Socket;
}

/**
 * Conexões do WhatsApp deste worker: uma por organização, com lease no banco (dois workers nunca
 * abrem a mesma sessão). A API só grava a intenção em whatsapp_sessions.wanted.
 */
export class WhatsAppSessions {
  private readonly entries = new Map<string, Entry>();
  private readonly retries = new Map<string, { count: number; at: number }>();
  private ticking: Promise<void> | null = null;
  private stopping = false;

  constructor(private readonly deps: Deps) {}

  /** Organizações conectadas e o provedor de cada uma. */
  connected(): { tenantId: string; provider: WhatsAppProvider }[] {
    return [...this.entries]
      .filter(([, e]) => e.connected)
      .map(([tenantId, e]) => ({ tenantId, provider: createBaileysProvider(e.socket, () => e.connected && !this.stopping) }));
  }

  tick(): Promise<void> {
    if (this.stopping) return Promise.resolve();
    this.ticking ??= this.run().finally(() => (this.ticking = null));
    return this.ticking;
  }

  /** Nenhum envio novo começa a partir daqui. */
  beginStop(): void {
    this.stopping = true;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await this.ticking;
    for (const tenantId of [...this.entries.keys()]) {
      await this.drop(tenantId);
      await this.update(tenantId, { lockedBy: null, lockedUntil: null });
    }
  }

  private async run(): Promise<void> {
    const { db, log } = this.deps;
    const rows = await db.whatsAppSession.findMany({ where: { OR: [{ wanted: true }, { status: { not: "DISCONNECTED" } }] }, select: { tenantId: true, wanted: true } });
    const active = new Set(rows.map((r) => r.tenantId));
    for (const tenantId of [...this.entries.keys()]) if (!active.has(tenantId)) await this.drop(tenantId);
    for (const { tenantId, wanted } of rows) {
      try {
        if (!(await this.lease(tenantId))) {
          // Outro worker assumiu: solta a conexão local.
          await this.drop(tenantId);
        } else if (!wanted) {
          await this.disconnect(tenantId);
        } else if (!this.entries.has(tenantId) && (this.retries.get(tenantId)?.at ?? 0) <= Date.now()) {
          await this.connect(tenantId);
        }
      } catch (err) {
        this.backoff(tenantId);
        log.error({ tenantId, err: (err as Error).name }, "falha na conexão do WhatsApp");
      }
    }
  }

  private async lease(tenantId: string): Promise<boolean> {
    const now = new Date();
    const { count } = await this.deps.db.whatsAppSession.updateMany({
      where: { tenantId, OR: [{ lockedBy: this.deps.workerId }, { lockedUntil: null }, { lockedUntil: { lt: now } }] },
      data: { lockedBy: this.deps.workerId, lockedUntil: new Date(now.getTime() + LEASE_MS) },
    });
    return count === 1;
  }

  /** Só altera a linha enquanto este worker tem o lease. */
  private async update(tenantId: string, data: Prisma.WhatsAppSessionUpdateManyMutationInput): Promise<void> {
    await this.deps.db.whatsAppSession.updateMany({ where: { tenantId, lockedBy: this.deps.workerId }, data });
  }

  private backoff(tenantId: string): void {
    const count = (this.retries.get(tenantId)?.count ?? 0) + 1;
    this.retries.set(tenantId, { count, at: Date.now() + Math.min(MAX_BACKOFF_MS, 5000 * 2 ** (count - 1)) });
  }

  private async connect(tenantId: string): Promise<void> {
    const { db, ring, log } = this.deps;
    const store = await loadAuthStore(db, ring, tenantId);
    const socket = (this.deps.open ?? openSocket)(store.state);
    const entry: Entry = { socket, store, connected: false, closing: false };
    this.entries.set(tenantId, entry);
    const fail = (err: unknown) => log.error({ tenantId, err: (err as Error).name }, "falha ao gravar a sessão do WhatsApp");

    let writes: Promise<void> = Promise.resolve();
    socket.ev.on("creds.update", (update) => {
      Object.assign(store.state.creds, update);
      store.saveCreds().catch(fail);
    });
    socket.ev.on("connection.update", (u) => {
      if (this.entries.get(tenantId) !== entry || entry.closing) return;
      // Na mesma volta do evento: um envio não pode começar numa conexão já fechada.
      if (u.connection === "open") entry.connected = true;
      if (u.connection === "close") {
        entry.connected = false;
        entry.closing = true;
      }
      const work = async () => {
        if (u.qr) await this.update(tenantId, { status: "QR", qrEnc: encryptSecret(ring, u.qr, `wa-qr:${tenantId}`), qrExpiresAt: new Date(Date.now() + QR_TTL_MS) });
        if (u.connection === "open") {
          this.retries.delete(tenantId);
          const phone = socket.user?.id.split(/[:@]/)[0];
          await this.update(tenantId, { status: "CONNECTED", phone: phone ? `+${phone}` : null, qrEnc: null, qrExpiresAt: null, lastError: null, connectedAt: new Date() });
          log.info({ tenantId }, "WhatsApp conectado");
        }
        if (u.connection === "close") {
          const code = (u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
          try {
            await this.closed(tenantId, entry, code);
          } finally {
            // Só agora o próximo tick pode reabrir (as chaves já foram gravadas ou apagadas).
            if (this.entries.get(tenantId) === entry) this.entries.delete(tenantId);
          }
        }
      };
      // Em série: "abriu" gravado depois de "caiu" deixaria a tela mostrando conectado.
      writes = writes.then(work).catch(fail);
    });
  }

  private async closed(tenantId: string, entry: Entry, code: number | undefined): Promise<void> {
    const paired = !!entry.store.state.creds.me;
    await entry.store.close();
    this.deps.log.warn({ tenantId, code }, "conexão do WhatsApp encerrada");
    const noQr = { qrEnc: null, qrExpiresAt: null };
    const giveUp = (lastError: string) => this.update(tenantId, { wanted: false, status: "DISCONNECTED", ...noQr, lastError, lockedBy: null, lockedUntil: null });
    const forget = () => this.deps.db.whatsAppAuthKey.deleteMany({ where: { tenantId } });

    if (code === DisconnectReason.restartRequired) {
      // Passo normal logo após ler o QR Code.
      await this.update(tenantId, { status: "CONNECTING", ...noQr });
    } else if (code === DisconnectReason.loggedOut || code === DisconnectReason.badSession || code === DisconnectReason.multideviceMismatch) {
      await forget();
      await giveUp("O aparelho foi desconectado pelo WhatsApp. Conecte de novo com o QR Code.");
    } else if (code === DisconnectReason.forbidden) {
      await forget();
      await giveUp("O WhatsApp recusou este número. Ele pode estar bloqueado.");
    } else if (code === DisconnectReason.connectionReplaced) {
      await giveUp("A conexão foi aberta em outro lugar.");
    } else if (!paired && code === DisconnectReason.timedOut) {
      await forget();
      await giveUp("O QR Code não foi lido a tempo. Conecte de novo.");
    } else {
      this.backoff(tenantId);
      await this.update(tenantId, { status: "CONNECTING", ...noQr, lastError: `Conexão perdida${code ? ` (código ${code})` : ""}. Tentando de novo.` });
    }
  }

  /** Pedido do administrador: encerra no WhatsApp e apaga as chaves. */
  private async disconnect(tenantId: string): Promise<void> {
    const entry = this.entries.get(tenantId);
    if (entry) {
      this.entries.delete(tenantId);
      entry.connected = false;
      await entry.socket.logout().catch(() => entry.socket.end(undefined));
      await entry.store.close();
    }
    this.retries.delete(tenantId);
    await this.deps.db.whatsAppAuthKey.deleteMany({ where: { tenantId } });
    await this.update(tenantId, { status: "DISCONNECTED", phone: null, qrEnc: null, qrExpiresAt: null, lastError: null, connectedAt: null, lockedBy: null, lockedUntil: null });
  }

  /** Fecha só a conexão local, mantendo a sessão para reabrir depois. */
  private async drop(tenantId: string): Promise<void> {
    const entry = this.entries.get(tenantId);
    if (!entry) return;
    this.entries.delete(tenantId);
    entry.connected = false;
    entry.socket.end(undefined);
    await entry.store.close();
  }
}
