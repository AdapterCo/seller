/**
 * Conversões de fuso sem dependências: períodos são definidos no fuso da organização
 * como [início, fim) e armazenados/consultados em UTC.
 */
function tzOffsetMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Meia-noite local de `day` (AAAA-MM-DD) no fuso informado, em UTC. */
export function startOfLocalDayUtc(day: string, timeZone: string): Date {
  const m = DATE_RE.exec(day);
  if (!m) throw new Error("Data deve estar no formato AAAA-MM-DD");
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  let utc = guess - tzOffsetMs(new Date(guess), timeZone);
  // Segunda passagem cobre transições de horário de verão.
  utc = guess - tzOffsetMs(new Date(utc), timeZone);
  return new Date(utc);
}

/** Período local [from, to] inclusivo em dias → intervalo UTC [início, fim). */
export function localDayRangeUtc(fromDay: string, toDay: string, timeZone: string): { start: Date; end: Date } {
  const start = startOfLocalDayUtc(fromDay, timeZone);
  const [y, mo, d] = toDay.split("-").map(Number) as [number, number, number];
  const next = new Date(Date.UTC(y, mo - 1, d + 1)).toISOString().slice(0, 10);
  const end = startOfLocalDayUtc(next, timeZone);
  if (end <= start) throw new Error("Período inválido");
  return { start, end };
}

export function isValidDay(day: string): boolean {
  const m = DATE_RE.exec(day);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === day;
}

/** Horário local (dia AAAA-MM-DD, hora, minuto) no fuso → instante UTC. */
export function localTimeToUtc(day: string, hour: number, minute: number, timeZone: string): Date {
  const m = DATE_RE.exec(day);
  if (!m) throw new Error("Data deve estar no formato AAAA-MM-DD");
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hour, minute);
  let utc = guess - tzOffsetMs(new Date(guess), timeZone);
  utc = guess - tzOffsetMs(new Date(utc), timeZone);
  return new Date(utc);
}

/** Partes locais de um instante: dia AAAA-MM-DD, dia da semana ISO (1=seg … 7=dom), HH:MM. */
export function localParts(date: Date, timeZone: string): { day: string; isoWeekday: number; time: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const weekdays: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
  return { day: `${get("year")}-${get("month")}-${get("day")}`, isoWeekday: weekdays[get("weekday")] ?? 0, time: `${get("hour")}:${get("minute")}` };
}

/** "dd/mm/aaaa HH:MM" no fuso informado (relatórios e exportações). */
export function formatLocalDateTime(date: Date, timeZone: string): string {
  const { day, time } = localParts(date, timeZone);
  const [y, m, d] = day.split("-");
  return `${d}/${m}/${y} ${time}`;
}

/** Dia local de hoje (AAAA-MM-DD) e quantidade de dias inclusivos entre dois dias. */
export function todayIn(timeZone: string, now = new Date()): string {
  return localParts(now, timeZone).day;
}

export function daysBetweenInclusive(fromDay: string, toDay: string): number {
  const a = Date.parse(`${fromDay}T00:00:00Z`);
  const b = Date.parse(`${toDay}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000) + 1;
}

/** Dias AAAA-MM-DD de `fromDay` até `toDay`, inclusive. */
export function eachDay(fromDay: string, toDay: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${fromDay}T00:00:00Z`), end = Date.parse(`${toDay}T00:00:00Z`); t <= end; t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}
