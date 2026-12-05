export type PrivateRole = "portfolio_admin" | "lead_operator";

export function privateRoleFromAccess(mode: string, role: string): PrivateRole | undefined {
  return mode === "admin" && (role === "portfolio_admin" || role === "lead_operator") ? role : undefined;
}

export function canDeleteLead(mode: string, role: PrivateRole | undefined): boolean {
  return mode === "admin" && role === "portfolio_admin";
}
