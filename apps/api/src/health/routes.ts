import type { Redis } from "ioredis";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";

const check = z.enum(["ok", "fail", "skipped"]);

/** Health checks sem segredos nem detalhes de infraestrutura. */
export function healthRoutes(redis: Redis | null): FastifyPluginAsyncZod {
  return async (app) => {
    app.get(
      "/health/live",
      {
        schema: { tags: ["health"], response: { 200: z.object({ status: z.literal("ok") }) } },
        config: { rateLimit: false },
      },
      async () => ({ status: "ok" as const }),
    );

    app.get(
      "/health/ready",
      {
        schema: {
          tags: ["health"],
          response: {
            200: z.object({ status: z.enum(["ok", "fail"]), checks: z.object({ database: check, redis: check }) }),
            503: z.object({ status: z.enum(["ok", "fail"]), checks: z.object({ database: check, redis: check }) }),
          },
        },
        config: { rateLimit: false },
      },
      async (req, reply) => {
        const withTimeout = <T>(p: Promise<T>) =>
          Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 2000))]);

        const database = await withTimeout(app.db.$queryRaw`SELECT 1`)
          .then(() => "ok" as const)
          .catch((err: unknown) => {
            req.log.warn({ err: (err as Error).message }, "readiness: banco indisponível");
            return "fail" as const;
          });
        const redisCheck = redis
          ? await withTimeout(redis.ping())
              .then(() => "ok" as const)
              .catch(() => "fail" as const)
          : ("skipped" as const);

        const ok = database === "ok" && redisCheck !== "fail";
        reply.header("Cache-Control", "no-store");
        return reply.status(ok ? 200 : 503).send({ status: ok ? "ok" : "fail", checks: { database, redis: redisCheck } });
      },
    );
  };
}
