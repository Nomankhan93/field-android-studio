// Document quarantine (2.45.0 WP-5, D-245-1): quarantine state first,
// scanning provider deferred. New volunteer-document uploads enter
// state='quarantined' with a client-computed sha256 pin and
// scan_status='pending'; they cannot be downloaded, shared, or reviewed
// until a scan pass (future provider, service-role RPC) or an authorized
// reviewer's manual release with a reason. Existing documents are
// grandfathered as scan_status='legacy_unscanned' and labelled as such --
// never silently presented as scanned.
//
// REAL-ID INTAKE STAYS OFF, server-enforced since migration 00910
// (app_private flag real_id_intake=false): the server refuses identity
// document upload, identity submission and identity review while off,
// matching this flag. Enabling intake needs the owner's explicit
// D-245-5 yes, flipping the server flag by deliberate migration/config
// with a recorded reason, and flipping this flag in the same change.
export const REAL_ID_INTAKE_ENABLED = false;

export type ScanStatus =
  | "pending"
  | "pass"
  | "fail"
  | "manual_release"
  | "legacy_unscanned";

export interface QuarantineFields {
  state: string;
  content_state?: string | null;
  // Absent while hosted migration 00780 is pending: rows then behave as
  // legacy (pre-quarantine) and are labelled that way.
  scan_status?: string | null;
  sha256_hash?: string | null;
  hash_mismatch?: boolean | null;
  scanner?: string | null;
  scanned_at?: string | null;
  quarantine_released_at?: string | null;
  quarantine_release_reason?: string | null;
}

export function scanStatusOf(doc: QuarantineFields): ScanStatus {
  const s = doc.scan_status;
  if (
    s === "pending" ||
    s === "pass" ||
    s === "fail" ||
    s === "manual_release" ||
    s === "legacy_unscanned"
  )
    return s;
  return doc.state === "quarantined" ? "pending" : "legacy_unscanned";
}

export function isQuarantined(doc: QuarantineFields): boolean {
  return doc.state === "quarantined";
}

/** Download/share/review-as-ready is allowed only for released or
 *  grandfathered-legacy documents, and never after a hash mismatch. */
export function isDocumentReleased(doc: QuarantineFields): boolean {
  if (doc.state !== "ready" || doc.hash_mismatch) return false;
  const s = scanStatusOf(doc);
  return s === "pass" || s === "manual_release" || s === "legacy_unscanned";
}

export function quarantineLabel(doc: QuarantineFields): string {
  if (doc.hash_mismatch)
    return "Quarantined — hash mismatch flagged; download blocked";
  switch (scanStatusOf(doc)) {
    case "pending":
      return "Quarantined — awaiting malware scan; download blocked";
    case "fail":
      return "Quarantined — scan failed; download blocked";
    case "pass":
      return `Scan passed${doc.scanner ? ` (${doc.scanner})` : ""}`;
    case "manual_release":
      return "Released from quarantine by reviewer (manual release, no scan)";
    case "legacy_unscanned":
      return "Legacy document — uploaded before quarantine, not scanned";
  }
}

export const QUARANTINE_UNAVAILABLE_MESSAGE =
  "Document quarantine is not available on the hosted service yet " +
  "(migration pending). Uploads follow the previous flow and are " +
  "treated as legacy unscanned until quarantine is hosted.";

/** True when an RPC error means hosted migration 00780 is not applied yet
 *  (unknown function / missing column), so the UI can degrade gracefully
 *  instead of failing the upload. Real validation errors return false. */
export function isQuarantineUnavailable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { message?: string; code?: string };
  if (e.code === "PGRST202" || e.code === "42883" || e.code === "42703")
    return true;
  const m = (e.message || "").toLowerCase();
  return (
    (m.includes("begin_document_upload") ||
      m.includes("begin_partner_ngo_document_upload") ||
      m.includes("reserve_organization_document") ||
      m.includes("release_partner_ngo_document") ||
      m.includes("release_organization_document") ||
      m.includes("organization_document_download_path")) &&
    (m.includes("does not exist") ||
      m.includes("could not find") ||
      m.includes("schema cache"))
  );
}

/** SHA-256 hex digest via WebCrypto (browser and Node >= 19 global). */
export async function sha256Hex(
  data: ArrayBuffer | Uint8Array,
): Promise<string> {
  const bytes =
    data instanceof Uint8Array
      ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
      : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes as ArrayBuffer);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function sha256OfFile(file: {
  arrayBuffer(): Promise<ArrayBuffer>;
}): Promise<string> {
  return sha256Hex(await file.arrayBuffer());
}

export function isSha256Hex(value: string | null | undefined): boolean {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

/** Verify downloaded bytes against the pinned hash. Legacy documents have
 *  no pin (null) and verify as 'unpinned', never as a pass. */
export async function verifyDownloadedHash(
  doc: QuarantineFields,
  data: ArrayBuffer | Uint8Array,
): Promise<"match" | "mismatch" | "unpinned"> {
  if (!isSha256Hex(doc.sha256_hash)) return "unpinned";
  return (await sha256Hex(data)) === doc.sha256_hash ? "match" : "mismatch";
}

/** Survey capture files (00820) have scan_status but no state column;
 *  released = pass/manual_release/legacy, never on hash mismatch. */
export function isCaptureReleased(doc: Omit<QuarantineFields, "state">): boolean {
  if (doc.hash_mismatch || doc.content_state === "reserved") return false;
  const st = scanStatusOf({ ...doc, state: "ready" });
  return st === "pass" || st === "manual_release" || st === "legacy_unscanned";
}
export function captureQuarantineLabel(doc: Omit<QuarantineFields, "state">): string {
  return quarantineLabel({ ...doc, state: isCaptureReleased(doc) ? "ready" : "quarantined" });
}
export const SURVEY_QUARANTINE_UNAVAILABLE_MESSAGE =
  "Survey attachment quarantine is not active on the server yet " +
  "(migration 20261013000820 pending — owner: supabase db push). " +
  "Attachments follow the previous flow until it is applied.";
export function isSurveyQuarantineUnavailable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { message?: string; code?: string };
  if (e.code === "PGRST202" || e.code === "42883" || e.code === "42703") return true;
  const m = (e.message || "").toLowerCase();
  return (m.includes("reserve_offline_capture_file") || m.includes("release_survey_capture") || m.includes("withdraw_survey_consent") || m.includes("finalize_survey_capture"))
    && (m.includes("does not exist") || m.includes("could not find") || m.includes("schema cache"));
}

export const SURVEY_REDACTION_UNAVAILABLE_MESSAGE =
  "Survey response redaction is not active on the server yet " +
  "(migration 20261013000840 pending — owner: supabase db push). " +
  "Response metadata is shown; answers stay hidden in this view until it is applied.";
export function isSurveyRedactionUnavailable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { message?: string; code?: string };
  if (e.code === "PGRST202" || e.code === "42883") return true;
  const m = (e.message || "").toLowerCase();
  return m.includes("survey_response") &&
    (m.includes("does not exist") || m.includes("could not find") || m.includes("schema cache"));
}
