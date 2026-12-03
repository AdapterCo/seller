export const DAYS = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"];

const join = (list: string[]) => (list.length < 2 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} e ${list.at(-1)}`);

/** "Segunda a sexta às 08:00 e 18:00, horário de Brasília." */
export function describeRule(weekdays: number[], times: string[], timeZone?: string): string {
  const d = [...weekdays].sort((a, b) => a - b);
  const consecutive = d.length > 2 && d.at(-1)! - d[0]! === d.length - 1;
  const days = d.length === 7 ? "Todos os dias" : consecutive ? `${DAYS[d[0]! - 1]} a ${DAYS[d.at(-1)! - 1]!.toLowerCase()}` : join(d.map((n, i) => (i ? DAYS[n - 1]!.toLowerCase() : DAYS[n - 1]!)));
  const zone = timeZone === "America/Sao_Paulo" ? "horário de Brasília" : `fuso ${timeZone}`;
  return `${days} às ${join([...times].sort())}, ${zone}.`;
}
