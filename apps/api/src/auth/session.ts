import type { Db, Role } from "@adapter/db";
import { hmacSha256Hex, randomToken, safeEqual } from "@adapter/shared/crypto";
import type { ApiConfig } from "../config";

export interface AuthContext {
  sessionId: string;
  userId: string;
  tenantId: string;
  role: Role;
  email: string;
  name: string;
}

export interface NewSession {
  token: string;
  csrfToken: string;
  expiresAt: Date;
}

/** Intervalo mínimo entre atualizações de last_seen_at (reduz escritas por requisição). */
const TOUCH_INTERVAL_MS = 60_000;

/**
 * Sessões opacas: o cookie carrega um token aleatório de 256 bits; o banco guarda apenas
 * HMAC-SHA256(SESSION_SECRET, token).
 *
 * CSRF: token derivado do token de sessão via HMAC com o mesmo segredo (padrão
 * "HMAC synchronizer token"). É estável durante a sessão — várias abas funcionam —,
 * não é armazenado e não pode ser calculado sem o cookie HttpOnly e o SESSION_SECRET.
 */
export class SessionService {
  private readonly db: Db;
  private readonly config: ApiConfig;

  constructor(db: Db, config: ApiConfig) {
    this.db = db;
    this.config = config;
  }

  private hash(token: string): string {
    return hmacSha256Hex(this.config.env.SESSION_SECRET, `session:${token}`);
  }

  csrfFor(sessionToken: string): string {
    return hmacSha256Hex(this.config.env.SESSION_SECRET, `csrf:${sessionToken}`);
  }

  verifyCsrf(sessionToken: string, provided: string | undefined): boolean {
    if (!provided || provided.length > 128) return false;
    return safeEqual(this.csrfFor(sessionToken), provided);
  }

  async create(params: { userId: string; tenantId: string; ip?: string; userAgent?: string }): Promise<NewSession> {
    const token = randomToken(32);
    const expiresAt = new Date(Date.now() + this.config.env.SESSION_TTL_HOURS * 3600_000);
    await this.db.session.create({
      data: {
        tokenHash: this.hash(token),
        userId: params.userId,
        tenantId: params.tenantId,
        ip: params.ip ?? null,
        userAgent: params.userAgent?.slice(0, 300) ?? null,
        expiresAt,
      },
    });
    return { token, csrfToken: this.csrfFor(token), expiresAt };
  }

  /**
   * Resolve a sessão a partir do token do cookie. Valida expiração absoluta, inatividade,
   * revogação, status do usuário e pertencimento atual à organização ativa (mudanças de
   * papel ou remoção de membro têm efeito imediato).
   */
  async resolve(token: string): Promise<AuthContext | null> {
    if (!token || token.length > 128) return null;
    const session = await this.db.session.findUnique({
      where: { tokenHash: this.hash(token) },
      include: { user: true },
    });
    if (!session || session.revokedAt) return null;
    const now = Date.now();
    const idleLimit = session.lastSeenAt.getTime() + this.config.env.SESSION_IDLE_MINUTES * 60_000;
    if (session.expiresAt.getTime() <= now || idleLimit <= now || session.user.status !== "ACTIVE") return null;

    const membership = await this.db.membership.findUnique({
      where: { tenantId_userId: { tenantId: session.tenantId, userId: session.userId } },
    });
    if (!membership) return null;

    if (now - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
      await this.db.session.update({ where: { id: session.id }, data: { lastSeenAt: new Date(now) } });
    }

    return {
      sessionId: session.id,
      userId: session.userId,
      tenantId: session.tenantId,
      role: membership.role,
      email: session.user.email,
      name: session.user.name,
    };
  }

  async revoke(sessionId: string): Promise<void> {
    await this.db.session.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  async revokeAllForUser(userId: string, exceptSessionId?: string, tx: Pick<Db, "session"> = this.db): Promise<void> {
    await tx.session.updateMany({
      where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
      data: { revokedAt: new Date() },
    });
  }

  async switchTenant(sessionId: string, tenantId: string): Promise<void> {
    await this.db.session.update({ where: { id: sessionId }, data: { tenantId } });
  }
}
