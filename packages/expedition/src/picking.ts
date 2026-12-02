import { PDFDocument, StandardFonts, type PDFFont } from "pdf-lib";

/**
 * Lista de separação gerada do MESMO snapshot de envios do lote (somente envios com etiqueta
 * gerada). Agrupa por SKU + variação; sem SKU usa item_id + variation_id — nunca só o título.
 * Não contém endereço, telefone ou nome de comprador.
 */
export interface SnapshotItem {
  itemId: string;
  variationId: string | null;
  sku: string | null;
  title: string;
  variationLabel: string | null;
  quantity: number;
}

export interface ShipmentSnapshot {
  shipmentExternalId: string;
  orders: { externalId: string; packId: string | null }[];
  items: SnapshotItem[];
}

export interface PickingLine {
  key: string;
  sku: string | null;
  itemId: string;
  variationId: string | null;
  title: string;
  variationLabel: string | null;
  units: number;
  orders: string[];
  shipments: string[];
}

export interface Picking {
  lines: PickingLine[];
  totalUnits: number;
  totalShipments: number;
  totalOrders: number;
}

export function pickingKey(i: SnapshotItem): string {
  return i.sku ? `sku:${i.sku}|var:${i.variationId ?? "-"}` : `item:${i.itemId}|var:${i.variationId ?? "-"}`;
}

const collator = new Intl.Collator("pt-BR", { numeric: true, sensitivity: "base" });

export function buildPicking(snapshots: ShipmentSnapshot[]): Picking {
  const lines = new Map<string, PickingLine>();
  const orders = new Set<string>();
  for (const s of snapshots) {
    for (const o of s.orders) orders.add(o.externalId);
    for (const i of s.items) {
      const key = pickingKey(i);
      const line =
        lines.get(key) ??
        ({ key, sku: i.sku, itemId: i.itemId, variationId: i.variationId, title: i.title, variationLabel: i.variationLabel, units: 0, orders: [], shipments: [] } satisfies PickingLine);
      line.units += i.quantity;
      if (!line.shipments.includes(s.shipmentExternalId)) line.shipments.push(s.shipmentExternalId);
      for (const o of s.orders) if (!line.orders.includes(o.externalId)) line.orders.push(o.externalId);
      lines.set(key, line);
    }
  }
  const sorted = [...lines.values()].sort(
    (a, b) =>
      // Com SKU primeiro (ordenados por SKU), depois sem SKU por nome.
      Number(a.sku === null) - Number(b.sku === null) ||
      collator.compare(a.sku ?? a.title, b.sku ?? b.title) ||
      collator.compare(a.variationLabel ?? "", b.variationLabel ?? "") ||
      a.key.localeCompare(b.key),
  );
  return {
    lines: sorted,
    totalUnits: sorted.reduce((n, l) => n + l.units, 0),
    totalShipments: snapshots.length,
    totalOrders: orders.size,
  };
}

/** Neutraliza fórmulas (CSV injection) e aplica aspas quando necessário. */
export function csvCell(value: string | number | null): string {
  let s = value === null ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function pickingCsv(p: Picking): string {
  const rows: (string | number | null)[][] = [["SKU", "Produto", "Variação", "Item", "Unidades", "Pedidos", "Envios"]];
  for (const l of p.lines) {
    rows.push([l.sku, l.title, l.variationLabel, l.variationId ? `${l.itemId}/${l.variationId}` : l.itemId, l.units, l.orders.join(" "), l.shipments.join(" ")]);
  }
  rows.push(["TOTAL", null, null, null, p.totalUnits, `${p.totalOrders} pedidos`, `${p.totalShipments} envios`]);
  // BOM + ";" para abrir corretamente no Excel pt-BR.
  return "﻿" + rows.map((r) => r.map(csvCell).join(";")).join("\r\n") + "\r\n";
}

/** Helvetica padrão usa WinAnsi: caracteres fora dele são substituídos (sem quebrar a geração). */
function winAnsi(font: PDFFont, text: string): string {
  let out = "";
  for (const ch of text.normalize("NFC")) {
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      out += "?";
    }
  }
  return out;
}

function fit(font: PDFFont, text: string, size: number, maxWidth: number): string {
  let t = text;
  while (t.length > 1 && font.widthOfTextAtSize(t, size) > maxWidth) t = t.slice(0, -2) + "…";
  return t;
}

export interface PickingMeta {
  title: string;
  subtitle: string;
}

export async function pickingPdf(p: Picking, meta: PickingMeta): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const A4: [number, number] = [595.28, 841.89];
  const margin = 40;
  const cols = { units: margin, sku: margin + 50, product: margin + 170 };
  const productWidth = A4[0] - margin - cols.product;
  let page = doc.addPage(A4);
  let y = A4[1] - margin;

  const header = () => {
    page.drawText(winAnsi(bold, meta.title), { x: margin, y, size: 14, font: bold });
    y -= 18;
    page.drawText(winAnsi(font, meta.subtitle), { x: margin, y, size: 9, font });
    y -= 22;
    for (const [x, label] of [[cols.units, "UNID."], [cols.sku, "SKU"], [cols.product, "PRODUTO / VARIAÇÃO"]] as const) {
      page.drawText(winAnsi(bold, label), { x, y, size: 9, font: bold });
    }
    y -= 6;
    page.drawLine({ start: { x: margin, y }, end: { x: A4[0] - margin, y }, thickness: 0.5 });
    y -= 14;
  };
  header();

  for (const l of p.lines) {
    const product = winAnsi(font, l.variationLabel ? `${l.title} (${l.variationLabel})` : l.title);
    const refs = winAnsi(font, `Envios: ${l.shipments.join(", ")}`);
    if (y < margin + 40) {
      page = doc.addPage(A4);
      y = A4[1] - margin;
      header();
    }
    page.drawText(`${l.units}x`, { x: cols.units, y, size: 11, font: bold });
    page.drawText(fit(font, winAnsi(font, l.sku ?? "(sem SKU)"), 10, 115), { x: cols.sku, y, size: 10, font });
    page.drawText(fit(font, product, 10, productWidth), { x: cols.product, y, size: 10, font });
    y -= 12;
    page.drawText(fit(font, refs, 7, productWidth), { x: cols.product, y, size: 7, font });
    y -= 14;
  }
  y -= 6;
  page.drawLine({ start: { x: margin, y: y + 10 }, end: { x: A4[0] - margin, y: y + 10 }, thickness: 0.5 });
  page.drawText(
    winAnsi(bold, `Total: ${p.totalUnits} unidades · ${p.lines.length} produtos · ${p.totalOrders} pedidos · ${p.totalShipments} envios`),
    { x: margin, y: y - 4, size: 10, font: bold },
  );
  doc.setTitle(meta.title);
  doc.setProducer("Adapter Seller");
  return doc.save();
}
