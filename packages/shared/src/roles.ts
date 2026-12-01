/**
 * Papéis por organização (Membership).
 * - OWNER: administração completa da organização.
 * - OPERATOR: expedição, geração de lotes e reimpressão.
 * - VIEWER: consulta, sem acesso a etiquetas (dados pessoais de compradores).
 */
export const ROLES = ["OWNER", "OPERATOR", "VIEWER"] as const;
export type Role = (typeof ROLES)[number];

export type Permission =
  | "org:manage"
  | "members:manage"
  | "accounts:manage"
  | "accounts:sync"
  | "sales:read"
  | "shipping:operate"
  | "labels:read"
  | "labels:reprint"
  | "recipients:manage"
  | "schedules:manage"
  | "audit:read";

const MATRIX: Record<Role, readonly Permission[]> = {
  OWNER: [
    "org:manage",
    "members:manage",
    "accounts:manage",
    "accounts:sync",
    "sales:read",
    "shipping:operate",
    "labels:read",
    "labels:reprint",
    "recipients:manage",
    "schedules:manage",
    "audit:read",
  ],
  OPERATOR: ["accounts:sync", "sales:read", "shipping:operate", "labels:read", "labels:reprint"],
  VIEWER: ["sales:read"],
};

export function can(role: Role, permission: Permission): boolean {
  return MATRIX[role].includes(permission);
}

export function permissionsOf(role: Role): readonly Permission[] {
  return MATRIX[role];
}
