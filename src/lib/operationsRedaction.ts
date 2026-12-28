// Operations redaction (migration 00930): beneficiary identity,
// sensitive free text and exact GPS are RPC-only with tier
// redaction. Until the owner applies 00930 on the hosted database,
// the new RPCs do not exist; surfaces fall back to explicit-column
// direct reads (never select("*")) and show this notice instead of
// crashing. After 00930 the RPC path is authoritative and the
// fallback is unreachable.
export const OPERATIONS_REDACTION_PENDING_NOTICE =
  "Operations redaction (migration 00930) is not active on the server yet. Showing the previous authorized view; identity snapshots and sensitive fields will move behind audited, tier-redacted access once the server update is applied.";

export const OPERATIONS_REDACTED_LABEL = "Withheld for your access tier";

export function isMissingOperationsRpc(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null;
  if (!e) return false;
  return (
    e.code === "PGRST202" ||
    e.code === "42883" ||
    /could not find the function|function .* does not exist/i.test(
      e.message || "",
    )
  );
}

export type OperationsTier =
  | "case_owner"
  | "project_manager"
  | "org_admin"
  | "break_glass"
  | "platform"
  | "auditor"
  | "assigned_worker"
  | "mixed"
  | null;

export function redactionNotice(payload: {
  redacted?: boolean;
  access_tier?: OperationsTier;
  gps_redacted?: boolean;
} | null | undefined): string {
  if (!payload) return "";
  if (payload.gps_redacted)
    return "Exact visit GPS is withheld under the D10a gate (recorder, project manager, capability holder, area focal in area, or break-glass only; consent withdrawal redacts for everyone).";
  if (!payload.redacted) return "";
  if (payload.access_tier === "auditor")
    return "Auditor metadata view: beneficiary identity, sensitive notes and exact GPS are withheld.";
  return "Redacted for your access tier: beneficiary identity, sensitive notes and exact GPS require a case-owner, project-manager, organization-admin or break-glass relationship. Exact reads are audit-logged.";
}
