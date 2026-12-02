import { PDFDocument } from "pdf-lib";

/**
 * Operações de PDF sem rasterização: páginas oficiais são copiadas como objetos PDF
 * (mesmas dimensões, orientação, códigos de barras e conteúdo). Nada é redesenhado,
 * recortado ou reduzido.
 */
export class InvalidPdfError extends Error {
  constructor(reason: string) {
    super(`PDF inválido: ${reason}`);
    this.name = "InvalidPdfError";
  }
}

export async function validatePdf(bytes: Uint8Array): Promise<{ pages: number }> {
  if (bytes.byteLength < 8 || Buffer.from(bytes.subarray(0, 5)).toString("latin1") !== "%PDF-") {
    throw new InvalidPdfError("cabeçalho ausente");
  }
  let pages: number;
  try {
    // pdf-lib é tolerante no load e pode falhar só ao acessar a árvore de páginas:
    // toda a inspeção fica dentro do try para que PDF corrompido vire InvalidPdfError.
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    pages = doc.getPageCount();
    doc.getPages().forEach((p) => p.getSize());
  } catch {
    throw new InvalidPdfError("estrutura corrompida");
  }
  if (pages < 1) throw new InvalidPdfError("sem páginas");
  return { pages };
}

/** Une PDFs na ordem dada; retorna os bytes e a página inicial (1-based) de cada parte. */
export async function mergePdfs(parts: Uint8Array[]): Promise<{ bytes: Uint8Array; pageStarts: number[]; pages: number }> {
  const out = await PDFDocument.create();
  const pageStarts: number[] = [];
  for (const part of parts) {
    const src = await PDFDocument.load(part, { updateMetadata: false });
    pageStarts.push(out.getPageCount() + 1);
    const copied = await out.copyPages(src, src.getPageIndices());
    for (const p of copied) out.addPage(p);
  }
  out.setProducer("Adapter Seller");
  out.setCreationDate(new Date());
  return { bytes: await out.save(), pageStarts, pages: out.getPageCount() };
}

/** Divide um PDF em PDFs de uma página cada (preservando a página original). */
export async function splitPages(bytes: Uint8Array): Promise<Uint8Array[]> {
  const src = await PDFDocument.load(bytes, { updateMetadata: false });
  const result: Uint8Array[] = [];
  for (const idx of src.getPageIndices()) {
    const one = await PDFDocument.create();
    const [page] = await one.copyPages(src, [idx]);
    one.addPage(page!);
    result.push(await one.save());
  }
  return result;
}

export async function pageSizes(bytes: Uint8Array): Promise<{ width: number; height: number }[]> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.getPages().map((p) => p.getSize());
}
