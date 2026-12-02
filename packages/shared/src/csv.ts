/**
 * CSV para Excel pt-BR: separador ";", BOM UTF-8 e CRLF.
 * Células que começam com = + - @ TAB CR são prefixadas com ' (injeção de fórmulas).
 */
export type CsvValue = string | number | null | undefined;

export function csvCell(value: CsvValue): string {
  let s = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const CSV_BOM = "\uFEFF";

export function csvLine(values: readonly CsvValue[]): string {
  return values.map(csvCell).join(";") + "\r\n";
}

export function toCsv(rows: readonly (readonly CsvValue[])[]): string {
  return CSV_BOM + rows.map(csvLine).join("");
}

/** Decimal em string ("1234.50") → formato pt-BR sem milhar ("1234,50"), lido como número pelo Excel. */
export function csvDecimal(value: string): string {
  return value.replace(".", ",");
}
