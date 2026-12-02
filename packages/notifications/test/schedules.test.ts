import { afterAll, describe, expect, it } from "vitest";
import { createManualRun, executeScheduleRun, occurrencesBetween, planScheduleRuns } from "../src/schedules";
import { addRecipient, getDb, setupEnv } from "./helpers";

afterAll(async () => {
  await getDb().$disconnect();
});

const TZ = "America/Sao_Paulo";

describe("ocorrências", () => {
  it("horários locais e dias da semana no fuso da organização", () => {
    const occ = occurrencesBetween({ times: ["08:00", "18:00"], weekdays: [1, 2, 3, 4, 5] }, TZ, new Date("2026-12-04T00:00:00Z"), new Date("2026-12-08T00:00:00Z"));
    // 04/12 sex 08:00 e 18:00; 05 e 06 fim de semana; 07/12 seg 08:00 e 18:00
    expect(occ.map((d) => d.toISOString())).toEqual([
      "2026-12-04T11:00:00.000Z",
      "2026-12-04T21:00:00.000Z",
      "2026-12-07T11:00:00.000Z",
      "2026-12-07T21:00:00.000Z",
    ]);
  });
});

describe("planejamento persistente", () => {
  async function schedule(env: Awaited<ReturnType<typeof setupEnv>>, activeSince: Date, extra: object = {}) {
    return env.db.schedule.create({
      data: { tenantId: env.tenantId, name: "Manhã", enabled: true, times: ["08:00"], weekdays: [1, 2, 3, 4, 5, 6, 7], activeSince, ...extra },
    });
  }

  it("cria a ocorrência uma única vez mesmo com ticks repetidos/concorrentes", async () => {
    const env = await setupEnv();
    const s = await schedule(env, new Date("2026-12-01T00:00:00Z"));
    const now = new Date("2026-12-01T11:10:00Z"); // 08:10 local
    await Promise.all([planScheduleRuns(env.db, now), planScheduleRuns(env.db, now), planScheduleRuns(env.db, now)]);
    const runs = await env.db.scheduleRun.findMany({ where: { scheduleId: s.id } });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "PENDING", occurrenceAt: new Date("2026-12-01T11:00:00Z") });
  });

  it("após reinício: até 60 min executa; mais antiga fica MISSED; antes da ativação ignora", async () => {
    const env = await setupEnv();
    const s = await schedule(env, new Date("2026-11-30T00:00:00Z"), { times: ["06:00", "07:30"] });
    const now = new Date("2026-12-01T11:00:00Z"); // 08:00 local; 06:00 (2h atrás) perdida, 07:30 (30 min) executa
    await planScheduleRuns(env.db, now);
    const runs = await env.db.scheduleRun.findMany({ where: { scheduleId: s.id, occurrenceAt: { gte: new Date("2026-12-01T00:00:00Z") } }, orderBy: { occurrenceAt: "asc" } });
    expect(runs.map((r) => [r.occurrenceAt.toISOString(), r.status])).toEqual([
      ["2026-12-01T09:00:00.000Z", "MISSED"],
      ["2026-12-01T10:30:00.000Z", "PENDING"],
    ]);
    const late = await schedule(env, new Date("2026-12-01T10:59:00Z"), { times: ["06:00"] });
    await planScheduleRuns(env.db, now);
    expect(await env.db.scheduleRun.count({ where: { scheduleId: late.id } })).toBe(0);
  });
});

describe("execução", () => {
  const deps = (env: Awaited<ReturnType<typeof setupEnv>>) => ({
    db: env.db,
    processBatch: (_tenantId: string, batchId: string) => env.process(batchId),
  });

  it("gera lote, envia documentos aos destinatários do agendamento e não duplica ao repetir", async () => {
    const env = await setupEnv();
    await env.addShipment({ orders: [[{ sku: "SKU-001", qty: 1 }]] });
    const r = await addRecipient(env.db, env.tenantId, { labels: true });
    const outsider = await addRecipient(env.db, env.tenantId, { labels: true });
    const s = await env.db.schedule.create({
      data: { tenantId: env.tenantId, name: "Envio", enabled: true, times: ["08:00"], weekdays: [1], generateLabels: true, sendDocuments: true, recipients: { create: { recipientId: r.id } } },
    });
    const runId = await createManualRun(env.db, env.tenantId, s.id);
    const out = await executeScheduleRun(deps(env), runId);
    expect(out.status).toBe("SUCCEEDED");
    const run = await env.db.scheduleRun.findUniqueOrThrow({ where: { id: runId } });
    expect(run.batchId).toBeTruthy();
    expect((await env.db.labelBatch.findUniqueOrThrow({ where: { id: run.batchId! } })).status).toBe("READY");
    const msgs = await env.db.outboxMessage.findMany({ where: { scheduleRunId: runId } });
    expect(msgs.map((m) => m.kind).sort()).toEqual(["LABELS", "PICKING", "SUMMARY"]);
    expect(msgs.every((m) => m.recipientId === r.id)).toBe(true);
    expect(msgs.some((m) => m.recipientId === outsider.id)).toBe(false);

    // Execução reivindicada não roda de novo; lote não é regenerado.
    expect((await executeScheduleRun(deps(env), runId)).status).toBe("SKIPPED_LOCKED");
    expect(await env.db.labelBatch.count({ where: { tenantId: env.tenantId } })).toBe(1);
  });

  it("não envia resumo vazio, salvo opção explícita", async () => {
    const env = await setupEnv();
    const r = await addRecipient(env.db, env.tenantId);
    const mk = (sendWhenEmpty: boolean) =>
      env.db.schedule.create({
        data: { tenantId: env.tenantId, name: "Resumo", enabled: true, times: ["08:00"], weekdays: [1], sendWhenEmpty, recipients: { create: { recipientId: r.id } } },
      });
    const quiet = await mk(false);
    const loud = await mk(true);
    const a = await executeScheduleRun(deps(env), await createManualRun(env.db, env.tenantId, quiet.id));
    const b = await executeScheduleRun(deps(env), await createManualRun(env.db, env.tenantId, loud.id));
    expect(a).toEqual({ status: "SKIPPED", messages: 0 });
    expect(b.status).toBe("SUCCEEDED");
    const msg = await env.db.outboxMessage.findFirstOrThrow({ where: { recipientId: r.id } });
    expect((msg.payload as { text: string }).text).toContain("Sem pedidos ou etiquetas pendentes");
  });

  it("agendamento de outra organização não pode ser disparado", async () => {
    const a = await setupEnv();
    const b = await setupEnv();
    const s = await b.db.schedule.create({ data: { tenantId: b.tenantId, name: "B", times: ["08:00"], weekdays: [1] } });
    await expect(createManualRun(a.db, a.tenantId, s.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
