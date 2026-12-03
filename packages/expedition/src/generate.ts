import type { Db, Prisma } from "@adapter/db";
import { evaluateShipment, MlApiError, type MlApi, type TokenService } from "@adapter/mercadolivre";
import { storedSettings } from "@adapter/shared/settings";
import type { Storage } from "@adapter/storage";
import { mergePdfs, splitPages, validatePdf } from "./pdf";
import { buildPicking, pickingCsv, pickingPdf, type ShipmentSnapshot } from "./picking";

/**
 * Processamento de lote (worker). Etapas: lease → revalidar envios → baixar etiquetas oficiais
 * → persistir cada etiqueta → unir em PDF (sem rasterizar) → lista de separação do mesmo
 * snapshot → finalizar (READY/PARTIAL/FAILED) somente após persistência bem-sucedida.
 * Falhas parciais preservam sucessos; retry reprocessa apenas pendentes.
 */
export interface GenerateConfig {
  /** individual (padrão): 1 envio por chamada — rastreabilidade garantida.
   *  chunk: até `chunkSize` por chamada; só aceito se páginas == envios, senão refaz individual. */
  fetchMode: "individual" | "chunk";
  chunkSize: number;
  leaseMs: number;
  retentionDays: number;
  /** Tamanho máximo de cada volume do PDF unido; acima disso o lote é dividido em volumes. */
  volumeMaxBytes: number;
  maxLabelBytes: number;
  timeZone?: string;
}

export const DEFAULT_GENERATE_CONFIG: GenerateConfig = {
  fetchMode: "individual",
  chunkSize: 50,
  leaseMs: 10 * 60_000,
  retentionDays: 7,
  volumeMaxBytes: 15 * 1024 * 1024,
  maxLabelBytes: 5 * 1024 * 1024,
};

export interface GenerateDeps {
  db: Db;
  storage: Storage;
  api: MlApi;
  tokens: TokenService;
  workerId: string;
  config?: Partial<GenerateConfig>;
  now?: () => Date;
}

export type GenerateOutcome =
  | { result: "SKIPPED_LOCKED" }
  | { result: "DONE"; status: "READY" | "PARTIAL" | "FAILED"; generated: number; failed: number; invalidated: number; files: number };

type ItemRow = Prisma.LabelBatchItemGetPayload<{ include: { shipment: true } }>;

function slug(v: string): string {
  return v.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 40) || "conta";
}

function localDate(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export async function processBatch(deps: GenerateDeps, job: { tenantId: string; batchId: string }): Promise<GenerateOutcome> {
  const cfg = { ...DEFAULT_GENERATE_CONFIG, ...deps.config };
  const now = deps.now ?? (() => new Date());
  const { db, storage } = deps;
  const { tenantId, batchId } = job;

  // ── Lease ──
  const leased = await db.labelBatch.updateMany({
    where: {
      id: batchId,
      tenantId,
      status: { in: ["PENDING", "PROCESSING"] },
      OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: now() } }],
    },
    data: { status: "PROCESSING", leaseOwner: deps.workerId, leaseExpiresAt: new Date(now().getTime() + cfg.leaseMs), attempts: { increment: 1 }, startedAt: now() },
  });
  if (leased.count === 0) return { result: "SKIPPED_LOCKED" };
  const extendLease = () =>
    db.labelBatch.updateMany({ where: { id: batchId, leaseOwner: deps.workerId }, data: { leaseExpiresAt: new Date(now().getTime() + cfg.leaseMs) } });

  const batch = await db.labelBatch.findFirstOrThrow({
    where: { id: batchId, tenantId },
    include: { account: true, tenant: { select: { timezone: true, settings: true } } },
  });
  const retentionDays = storedSettings(batch.tenant.settings).fileRetentionDays ?? cfg.retentionDays;
  const timeZone = cfg.timeZone ?? batch.tenant.timezone;
  const items = await db.labelBatchItem.findMany({ where: { batchId, tenantId }, include: { shipment: true }, orderBy: { position: "asc" } });

  // ── Token (401 → renova uma vez) ──
  let token: string | null = null;
  const withToken = async <T>(fn: (t: string) => Promise<T>): Promise<T> => {
    token ??= await deps.tokens.getAccessToken(tenantId, batch.accountId);
    try {
      return await fn(token);
    } catch (err) {
      if (err instanceof MlApiError && err.status === 401) {
        token = await deps.tokens.getAccessToken(tenantId, batch.accountId, token);
        return fn(token);
      }
      throw err;
    }
  };

  const fail = async (item: ItemRow, code: string, message: string) => {
    await db.labelBatchItem.update({ where: { id: item.id }, data: { status: "FAILED", errorCode: code, errorMessage: message.slice(0, 300), attempts: { increment: 1 } } });
    item.status = "FAILED";
  };
  const invalidate = async (item: ItemRow, reason: string) => {
    await db.$transaction([
      db.labelBatchItem.update({ where: { id: item.id }, data: { status: "INVALIDATED", reservationActive: false, errorCode: "INVALIDATED", errorMessage: reason } }),
      db.shipment.update({ where: { id: item.shipmentId }, data: { labelState: "INVALIDATED", invalidatedAt: now(), labelReason: reason } }),
    ]);
    item.status = "INVALIDATED";
  };
  const storeLabel = async (item: ItemRow, pdf: Uint8Array) => {
    const { pages } = await validatePdf(pdf);
    const obj = await storage.put(pdf, { prefix: "labels" });
    await db.labelBatchItem.update({
      where: { id: item.id },
      data: {
        labelStorageKey: obj.key,
        labelSha256: obj.sha256,
        labelPages: pages,
        labelExpiresAt: new Date(now().getTime() + retentionDays * 86400_000),
        status: "GENERATED",
        errorCode: null,
        errorMessage: null,
        attempts: { increment: 1 },
      },
    });
    item.status = "GENERATED";
    item.labelStorageKey = obj.key;
    item.labelPages = pages;
  };

  try {
    // ── 1. Reimpressão com etiqueta ainda válida: reutiliza sem chamar a API ──
    for (const item of items) {
      if (item.status === "PENDING" && batch.kind === "REPRINT" && item.labelStorageKey && (await storage.size(item.labelStorageKey)) !== null) {
        await db.labelBatchItem.update({ where: { id: item.id }, data: { status: "GENERATED" } });
        item.status = "GENERATED";
      }
    }

    // ── 2. Revalidação do status oficial antes de gerar ──
    const toFetch: ItemRow[] = [];
    for (const item of items.filter((i) => i.status === "PENDING")) {
      try {
        const shipment = await withToken((t) => deps.api.getShipment(t, item.shipment.externalId));
        const orders = await db.order.findMany({ where: { tenantId, shipments: { some: { shipmentId: item.shipmentId } } }, select: { status: true } });
        const ev = evaluateShipment(shipment, orders.map((o) => o.status));
        await db.shipment.update({
          where: { id: item.shipmentId },
          data: { status: shipment.status, substatus: shipment.substatus, logisticType: shipment.logisticType, mode: shipment.mode, lastUpdated: shipment.lastUpdated },
        });
        if (ev.state === "INVALIDATED") await invalidate(item, ev.reason);
        else if (!ev.applicable || ev.state !== "ELIGIBLE") await fail(item, "NOT_PRINTABLE", ev.reason);
        else toFetch.push(item);
      } catch (err) {
        if (err instanceof MlApiError) await fail(item, err.code, err.message);
        else throw err;
      }
      await extendLease();
    }

    // ── 3. Download das etiquetas oficiais ──
    const fetchOne = async (item: ItemRow) => {
      try {
        const pdf = await withToken((t) => deps.api.getLabelsPdf(t, [item.shipment.externalId], cfg.maxLabelBytes));
        await storeLabel(item, pdf);
      } catch (err) {
        if (err instanceof MlApiError) await fail(item, err.code, err.message);
        else if (err instanceof Error && err.name === "InvalidPdfError") await fail(item, "INVALID_PDF", err.message);
        else throw err;
      }
    };
    if (cfg.fetchMode === "chunk") {
      for (let i = 0; i < toFetch.length; i += cfg.chunkSize) {
        const chunk = toFetch.slice(i, i + cfg.chunkSize);
        let pages: Uint8Array[] | null = null;
        try {
          const pdf = await withToken((t) => deps.api.getLabelsPdf(t, chunk.map((c) => c.shipment.externalId), cfg.maxLabelBytes * chunk.length));
          const split = await splitPages(pdf);
          // Associação página↔envio não é documentada: só aceita 1 página por envio.
          if (split.length === chunk.length) pages = split;
        } catch (err) {
          if (!(err instanceof MlApiError) && !(err instanceof Error && /PDF|parse/i.test(err.message))) throw err;
        }
        if (pages) for (const [idx, item] of chunk.entries()) await storeLabel(item, pages[idx]!);
        else for (const item of chunk) await fetchOne(item);
        await extendLease();
      }
    } else {
      for (const item of toFetch) {
        await fetchOne(item);
        await extendLease();
      }
    }

    // ── 4. Arquivos finais a partir das etiquetas geradas (ordem do lote) ──
    const generated = items.filter((i) => i.status === "GENERATED");
    const created: { kind: "LABELS_PDF" | "PICKING_PDF" | "PICKING_CSV"; key: string; sha256: string; bytes: number; pages: number | null; fileName: string; mime: string; volume: number | null }[] = [];
    const pageInfo = new Map<string, { pageStart: number; pageCount: number }>();
    const dateStr = localDate(now(), timeZone);
    const base = `${slug(batch.account.nickname ?? batch.account.sellerId)}_${dateStr}_lote${batch.number ?? batch.id.slice(0, 8)}`;

    if (generated.length > 0) {
      const parts: { item: ItemRow; bytes: Buffer }[] = [];
      for (const item of generated) parts.push({ item, bytes: await storage.read(item.labelStorageKey!) });
      // Volumes: agrupa etiquetas até o limite de tamanho (nunca divide uma etiqueta).
      const volumes: (typeof parts)[] = [[]];
      let size = 0;
      for (const p of parts) {
        if (size + p.bytes.byteLength > cfg.volumeMaxBytes && volumes.at(-1)!.length > 0) {
          volumes.push([]);
          size = 0;
        }
        volumes.at(-1)!.push(p);
        size += p.bytes.byteLength;
      }
      for (const [vIdx, vol] of volumes.entries()) {
        const merged = await mergePdfs(vol.map((p) => p.bytes));
        vol.forEach((p, i) => pageInfo.set(p.item.id, { pageStart: merged.pageStarts[i]!, pageCount: p.item.labelPages ?? 1 }));
        const obj = await storage.put(merged.bytes, { prefix: "batches" });
        const suffix = volumes.length > 1 ? `_vol${vIdx + 1}de${volumes.length}` : "";
        created.push({ kind: "LABELS_PDF", ...obj, pages: merged.pages, fileName: `etiquetas_${base}${suffix}.pdf`, mime: "application/pdf", volume: volumes.length > 1 ? vIdx + 1 : null });
      }

      const picking = buildPicking(generated.map((g) => g.snapshot as unknown as ShipmentSnapshot));
      const pdf = await pickingPdf(picking, {
        title: `Lista de separação — lote ${batch.number ?? ""} — ${batch.account.nickname ?? batch.account.sellerId}`,
        subtitle: `${dateStr} · ${generated.length} envios${batch.kind === "REPRINT" ? " · REIMPRESSÃO" : ""}`,
      });
      const pdfObj = await storage.put(pdf, { prefix: "picking" });
      created.push({ kind: "PICKING_PDF", ...pdfObj, pages: (await validatePdf(pdf)).pages, fileName: `separacao_${base}.pdf`, mime: "application/pdf", volume: null });
      const csv = Buffer.from(pickingCsv(picking), "utf8");
      const csvObj = await storage.put(csv, { prefix: "picking" });
      created.push({ kind: "PICKING_CSV", ...csvObj, pages: null, fileName: `separacao_${base}.csv`, mime: "text/csv; charset=utf-8", volume: null });
    }

    // ── 5. Finalização atômica ──
    const failed = items.filter((i) => i.status === "FAILED");
    const invalidated = items.filter((i) => i.status === "INVALIDATED");
    const status = generated.length === 0 ? "FAILED" : failed.length > 0 ? "PARTIAL" : "READY";
    const expiresAt = new Date(now().getTime() + retentionDays * 86400_000);
    const previousFiles = await db.fileArtifact.findMany({ where: { batchId, tenantId, deletedAt: null } });

    await db.$transaction(async (tx) => {
      for (const [id, info] of pageInfo) await tx.labelBatchItem.update({ where: { id }, data: info });
      // Arquivos anteriores (retry) são substituídos pelos novos.
      if (previousFiles.length) await tx.fileArtifact.updateMany({ where: { id: { in: previousFiles.map((f) => f.id) } }, data: { deletedAt: now() } });
      for (const f of created) {
        await tx.fileArtifact.create({
          data: { tenantId, batchId, kind: f.kind, storageKey: f.key, fileName: f.fileName, mimeType: f.mime, sha256: f.sha256, bytes: f.bytes, pages: f.pages, volume: f.volume, expiresAt },
        });
      }
      if (batch.kind === "NORMAL") {
        await tx.shipment.updateMany({ where: { tenantId, id: { in: generated.map((g) => g.shipmentId) } }, data: { labelState: "GENERATED" } });
        await tx.shipment.updateMany({ where: { tenantId, id: { in: failed.map((g) => g.shipmentId) } }, data: { labelState: "FAILED" } });
      }
      await tx.labelBatch.update({
        where: { id: batchId },
        data: {
          status,
          finishedAt: now(),
          leaseOwner: null,
          leaseExpiresAt: null,
          errorSummary:
            failed.length || invalidated.length
              ? `${failed.length} com falha, ${invalidated.length} invalidado(s) de ${items.length} envios`
              : null,
        },
      });
    });
    for (const f of previousFiles) await storage.delete(f.storageKey).catch(() => undefined);

    return { result: "DONE", status, generated: generated.length, failed: failed.length, invalidated: invalidated.length, files: created.length };
  } catch (err) {
    // Erro inesperado: libera o lease para nova tentativa; itens já persistidos são preservados.
    await db.labelBatch.updateMany({ where: { id: batchId, leaseOwner: deps.workerId }, data: { status: "PENDING", leaseOwner: null, leaseExpiresAt: null } });
    throw err;
  }
}
