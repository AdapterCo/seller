import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { mergePdfs, pageSizes, validatePdf } from "../src/pdf";
import { buildPicking, csvCell, pickingCsv, pickingPdf, type ShipmentSnapshot } from "../src/picking";

const snap = (id: string, items: ShipmentSnapshot["items"], orders = [`O${id}`]): ShipmentSnapshot => ({
  shipmentExternalId: id,
  orders: orders.map((o) => ({ externalId: o, packId: null })),
  items,
});
const item = (o: Partial<ShipmentSnapshot["items"][number]>) => ({ itemId: "MLB1", variationId: null, sku: null, title: "Produto", variationLabel: null, quantity: 1, ...o });

describe("lista de separação", () => {
  it("agrupa por SKU+variação, sem SKU por item+variação, nunca só por título", () => {
    const p = buildPicking([
      snap("S1", [item({ sku: "SKU-002", title: "Suporte branco", quantity: 2 }), item({ sku: "SKU-001", title: "Suporte preto", variationId: "V1", variationLabel: "Cor: Preto" })]),
      snap("S2", [item({ sku: "SKU-001", title: "Suporte preto", variationId: "V1", variationLabel: "Cor: Preto", quantity: 3 })], ["O2", "O3"]),
      snap("S3", [item({ sku: "SKU-001", title: "Suporte preto", variationId: "V2", variationLabel: "Cor: Azul" })]),
      // Mesmo título, itens diferentes, sem SKU: linhas separadas.
      snap("S4", [item({ itemId: "MLB9", title: "Camiseta" }), item({ itemId: "MLB8", title: "Camiseta" })]),
    ]);
    expect(p.lines.map((l) => [l.sku, l.variationId, l.itemId, l.units])).toEqual([
      ["SKU-001", "V2", "MLB1", 1],
      ["SKU-001", "V1", "MLB1", 4],
      ["SKU-002", null, "MLB1", 2],
      [null, null, "MLB8", 1],
      [null, null, "MLB9", 1],
    ]);
    expect(p.lines[1]!.shipments).toEqual(["S1", "S2"]);
    expect(p.lines[1]!.orders).toEqual(["OS1", "O2", "O3"]);
    expect(p).toMatchObject({ totalUnits: 9, totalShipments: 4, totalOrders: 5 });
  });

  it("CSV neutraliza fórmulas, usa ; e BOM", () => {
    expect(csvCell("=HYPERLINK(\"x\")")).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-2")).toBe("'-2");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell("a;b")).toBe('"a;b"');
    const csv = pickingCsv(buildPicking([snap("S1", [item({ sku: "=1+1", title: "Ação; teste", quantity: 2 })])]));
    expect(csv.startsWith("﻿SKU;Produto;")).toBe(true);
    expect(csv).toContain(`'=1+1;"Ação; teste"`);
    expect(csv).not.toMatch(/endereço|telefone/i);
  });

  it("PDF da separação é válido, A4, suporta acentos e caracteres fora do WinAnsi", async () => {
    const lines = Array.from({ length: 80 }, (_, i) => snap(`S${i}`, [item({ sku: `SKU-${String(i).padStart(3, "0")}`, title: `Produção nº ${i} — ✓ emoji 📦` })]));
    const bytes = await pickingPdf(buildPicking(lines), { title: "Lista de separação — lote 1", subtitle: "01/12/2026" });
    const { pages } = await validatePdf(bytes);
    expect(pages).toBeGreaterThan(1);
    const sizes = await pageSizes(bytes);
    expect(Math.round(sizes[0]!.width)).toBe(595);
  });
});

describe("união de PDFs", () => {
  it("preserva dimensões e orientação de cada página e rejeita PDF inválido", async () => {
    const mk = async (w: number, h: number, n = 1) => {
      const d = await PDFDocument.create();
      for (let i = 0; i < n; i++) d.addPage([w, h]);
      return d.save();
    };
    const merged = await mergePdfs([await mk(283.46, 425.2), await mk(425.2, 283.46, 2), await mk(595.28, 841.89)]);
    expect(merged.pageStarts).toEqual([1, 2, 4]);
    const sizes = await pageSizes(merged.bytes);
    expect(sizes.map((s) => [Math.round(s.width), Math.round(s.height)])).toEqual([[283, 425], [425, 283], [425, 283], [595, 842]]);
    await expect(validatePdf(Buffer.from("not a pdf"))).rejects.toThrow(/cabeçalho/);
    await expect(validatePdf(Buffer.from("%PDF-1.7 lixo"))).rejects.toThrow();
  });
});
