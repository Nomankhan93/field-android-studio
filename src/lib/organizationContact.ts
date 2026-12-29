// Step 3 server authority (migration 00950): organization phone and
// address are RPC-only for entitled callers (own-organization admin
// or organization review). Directory surfaces select the safe column
// list below, never select("*"). Until the owner applies 00950 on
// the hosted database the RPC does not exist, so entitled surfaces
// fall back to the previous explicit-column direct read; after 00950
// that fallback is unreachable (the columns are revoked).
import { db, rpc } from "./supabase/client";

export const ORGANIZATION_DIRECTORY_COLUMNS =
  "id,name,registration_number,contact_person,email,areas,programs,status,created_at,operations_version,verification_revision,logo_path,logo_updated_at,settings_version";

export type OrganizationContactDetail = {
  id: string;
  contact_person: string;
  email: string;
  phone: string;
  address: string;
  registration_number: string;
};

function isMissingContactRpc(error: unknown): boolean {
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

/** Entitled contact detail; throws for non-entitled callers. */
export async function fetchOrganizationContactDetail(
  organizationId: string,
): Promise<OrganizationContactDetail> {
  try {
    return (await rpc("organization_contact_detail" as never, {
      p_org: organizationId,
    } as never)) as unknown as OrganizationContactDetail;
  } catch (error) {
    if (!isMissingContactRpc(error) || !db) throw error;
    // Pre-00950 hosted database: previous authorized direct read.
    const result = await db
      .from("organizations")
      .select("id,contact_person,email,phone,address,registration_number")
      .eq("id", organizationId)
      .single();
    if (result.error) throw result.error;
    return result.data as OrganizationContactDetail;
  }
}
