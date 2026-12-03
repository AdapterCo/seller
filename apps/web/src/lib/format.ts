import type { Money } from "../services/api";

/** Formata Decimal recebido como string, sem cálculos em float. */
export function formatMoney(value: string, currency = "BRL"): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency }).format(Number(value));
}

/** Moedas diferentes nunca são somadas. */
export function formatMoneyList(list: Money[]): string {
  if (list.length === 0) return formatMoney("0");
  return list.map((m) => formatMoney(m.amount, m.currency)).join(" + ");
}

export const formatNumber = (n: number) => new Intl.NumberFormat("pt-BR").format(n);

export function formatDateTime(value: string | Date, timeZone?: string): string {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone }).format(new Date(value));
}

/** Data AAAA-MM-DD no fuso informado, deslocada em dias de calendário. */
export function localDay(offsetDays: number, timeZone: string, now = new Date()): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

/** "2026-11-30" → "30/11". */
export const shortDay = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;

export function formatBytes(n: number): string {
  return n < 1024 * 1024 ? `${Math.max(1, Math.ceil(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}

export function formatLag(seconds: number | null): string {
  if (seconds === null) return "nunca";
  if (seconds < 60) return "há menos de 1 min";
  if (seconds < 7200) return `há ${Math.round(seconds / 60)} min`;
  return `há ${Math.round(seconds / 3600)} h`;
}

export const plural = (n: number, one: string, many: string) => `${formatNumber(n)} ${n === 1 ? one : many}`;

/** Variação percentual; nula sem base comparável. */
export function variation(current: number, previous: number): number | null {
  return previous > 0 ? Math.round(((current - previous) / previous) * 100) : null;
}

export function moneyVariation(current: Money[], previous: Money[]): number | null {
  if (current.length > 1 || previous.length !== 1) return null;
  if (current[0] && current[0].currency !== previous[0]!.currency) return null;
  return variation(Number(current[0]?.amount ?? 0), Number(previous[0]!.amount));
}
