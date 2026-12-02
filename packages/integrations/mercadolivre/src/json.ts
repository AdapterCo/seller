/**
 * JSON.parse que preserva TODO número como o texto original (string).
 * IDs do Mercado Livre podem exceder Number.MAX_SAFE_INTEGER e valores monetários
 * chegam com ruído de ponto flutuante (ex.: 14.290000000000001); converter cedo para
 * number perderia precisão. Os mapeadores convertem explicitamente quando seguro.
 * Usa o terceiro argumento do reviver (context.source), disponível no Node ≥ 22.
 */
type Reviver = (this: unknown, key: string, value: unknown, context?: { source?: string }) => unknown;

const preserveNumbers: Reviver = (_key, value, context) =>
  typeof value === "number" && context?.source !== undefined ? context.source : value;

export function parseJsonPreservingNumbers(text: string): unknown {
  return JSON.parse(text, preserveNumbers as (key: string, value: unknown) => unknown);
}
