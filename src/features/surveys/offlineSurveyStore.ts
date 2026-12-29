import {prepareSurveyAttachments} from "./fieldAttachments";
import type { Database, Json } from "../../lib/supabase/database.types";
import { db } from "../../lib/supabase/client";
import {friendlyError} from "../../lib/observability";
import {offlineOwner} from "./fieldOwner";
import {classifyQueueFailure,nextQueueTransition,type QueueFailureKind} from "./queuePolicy";
export {MAX_QUEUE_ATTEMPTS} from "./queuePolicy";
export {offlineOwner,rememberFieldOwner,lockFieldDevice} from "./fieldOwner";


type SaveArgs = Database["public"]["Functions"]["save_survey_response"]["Args"];

export type SurveyDeviceDraft = {
  person: string;
  household: string;
  name: string;
  birth: string;
  householdLabel: string;
  answers: Record<string, Json>;
  consent: {
    governance_version?: number;
    agreed: boolean;
    method: string;
    representative: string;
    relationship: string;
  };
};

type Cipher = { iv: string; data: string };
type QueueState = "pending" | "needs_attention";
type StoredQueue = {
  id: string;
  ownerId: string;
  projectId: string;
  responseId: string | null;
  syncingAt?: number;
  createdAt: number;
  updatedAt: number;
  attempts: number;
  nextAttemptAt: number;
  state: QueueState;
  error: string;
  recoveredAt?: number;
  failureKind?: QueueFailureKind;
  cipher: Cipher;
};
type StoredDraft = {
  id: string;
  ownerId: string;
  projectId: string;
  responseId: string | null;
  updatedAt: number;
  cipher: Cipher;
};

export type SurveyQueueSummary = {
  pending: number;
  attention: number;
  total: number;
  waiting: number;
  backoffUntil: number | null;
};

const DB_NAME = "poem-field-store-v1";
const DB_VERSION = 2;
const KEY_ID = "survey-device-key";
let database: Promise<IDBDatabase> | null = null;

function request<T>(value: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    value.onsuccess = () => resolve(value.result);
    value.onerror = () => reject(value.error || new Error("Device storage failed"));
  });
}

function transactionDone(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Device storage transaction failed"));
    tx.onabort = () => reject(tx.error || new Error("Device storage transaction aborted"));
  });
}

function openDatabase() {
  if (database) return database;
  if (!("indexedDB" in window))
    return Promise.reject(new Error("Encrypted device storage is unavailable in this browser"));
  database = new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, DB_VERSION);
    open.onupgradeneeded = () => {
      const value = open.result;
      if (!value.objectStoreNames.contains("field_records")) value.createObjectStore("field_records", { keyPath: "id" });
      if (!value.objectStoreNames.contains("keys")) value.createObjectStore("keys", { keyPath: "id" });
      if (!value.objectStoreNames.contains("drafts")) value.createObjectStore("drafts", { keyPath: "id" });
      if (!value.objectStoreNames.contains("queue")) value.createObjectStore("queue", { keyPath: "id" });
    };
    open.onblocked = () => { database=null;reject(new Error("Close other FieldLance tabs to upgrade offline storage")); };
    open.onsuccess = () => { open.result.onversionchange=()=>{open.result.close();database=null};resolve(open.result); };
    open.onerror = () => { database = null; reject(open.error || new Error("Could not open encrypted device storage")); };
  });
  return database;
}

function toBase64(bytes: Uint8Array) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

function fromBase64(value: string) {
  const text = atob(value);
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

async function deviceKey() {
  if (!window.crypto?.subtle)
    throw new Error("Secure browser encryption is unavailable; online save is required");
  const value = await openDatabase();
  const readTx = value.transaction("keys", "readonly");
  const found = (await request(readTx.objectStore("keys").get(KEY_ID))) as
    | { id: string; key: CryptoKey }
    | undefined;
  await transactionDone(readTx);
  if (found?.key) return found.key;
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const writeTx = value.transaction("keys", "readwrite");
  // IDB serializes readwrite transactions across tabs. Recheck inside the
  // same transaction as insertion; never overwrite another writer's key.
  const done = transactionDone(writeTx);
  const keys = writeTx.objectStore("keys");
  const winner = await request(keys.get(KEY_ID)) as { key: CryptoKey } | undefined;
  if (!winner?.key) keys.add({ id: KEY_ID, key });
  await done;
  return winner?.key || key;
}

async function encrypt(value: unknown): Promise<Cipher> {
  const key = await deviceKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(value));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain);
  return { iv: toBase64(iv), data: toBase64(new Uint8Array(encrypted)) };
}

async function decrypt<T>(cipher: Cipher): Promise<T> {
  const key = await deviceKey();
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(cipher.iv) },
    key,
    fromBase64(cipher.data),
  );
  return JSON.parse(new TextDecoder().decode(plain)) as T;
}

function draftId(ownerId: string, projectId: string, responseId: string | null) {
  return `${ownerId}:${projectId}:${responseId || "new"}`;
}
function queueId(ownerId: string, requestId: string) {
  return `${ownerId}:${requestId}`;
}
function changed() {
  window.dispatchEvent(new Event("poem:survey-queue-change"));
}

// Eviction guard (offline audit A2, cheap slice): ask the browser for
// persistent storage the first time field data is downloaded, drafted,
// or queued in a session — not only from a manual Device-tab button.
// Fire-and-forget: a refusal must never block capture, and the Device
// tab surfaces persisted() honestly. This does not protect against a
// user clearing site data; recovery copy must never instruct that.
let persistRequested = false;
export function requestPersistentStorage() {
  if (persistRequested) return;
  persistRequested = true;
  try {
    void navigator.storage?.persist?.().catch(() => undefined);
  } catch { /* storage API unavailable; capture continues */ }
}
export async function storagePersisted(): Promise<boolean | null> {
  try {
    if (!navigator.storage?.persisted) return null;
    return await navigator.storage.persisted();
  } catch { return null; }
}

export async function saveSurveyDeviceDraft(
  ownerId: string,
  projectId: string,
  responseId: string | null,
  payload: SurveyDeviceDraft,
) {
  const generation=fieldGeneration(ownerId);
  requestPersistentStorage();
  const value = await openDatabase();
  await assertOwner(ownerId);assertFieldGeneration(ownerId,generation);
  const cipher = await encrypt(payload);
  await assertOwner(ownerId);assertFieldGeneration(ownerId,generation);
  const tx = value.transaction("drafts", "readwrite");
  const row: StoredDraft = {
    id: draftId(ownerId, projectId, responseId),
    ownerId,
    projectId,
    responseId,
    updatedAt: Date.now(),
    cipher,
  };
  tx.objectStore("drafts").put(row);
  await transactionDone(tx);
}

export async function loadSurveyDeviceDraft(
  ownerId: string,
  projectId: string,
  responseId: string | null,
) {
  const value = await openDatabase();
  const tx = value.transaction("drafts", "readonly");
  const row = (await request(
    tx.objectStore("drafts").get(draftId(ownerId, projectId, responseId)),
  )) as StoredDraft | undefined;
  await transactionDone(tx);
  if (!row || row.ownerId !== ownerId || row.projectId !== projectId) return null;
  await assertOwner(ownerId);
  const payload=await decrypt<SurveyDeviceDraft>(row.cipher);await assertOwner(ownerId);return payload;
}

export async function deleteSurveyDeviceDraft(
  ownerId: string,
  projectId: string,
  responseId: string | null,
) {
  const value = await openDatabase();
  const tx = value.transaction("drafts", "readwrite");
  tx.objectStore("drafts").delete(draftId(ownerId, projectId, responseId));
  await transactionDone(tx);
}

export async function enqueueSurveySave(ownerId: string, args: SaveArgs) {
  requestPersistentStorage();
  const generation=fieldGeneration(ownerId);await assertOwner(ownerId);
  if (!args.p_request_id || !args.p_project) throw new Error("Survey request and project IDs are required");
  const requestId = args.p_request_id;
  const projectId = args.p_project;
  const value = await openDatabase();
  const id = queueId(ownerId, requestId);
  const tx0 = value.transaction("queue", "readonly");
  const existing = (await request(tx0.objectStore("queue").get(id))) as StoredQueue | undefined;
  await transactionDone(tx0);
  if (existing) return;
  const cipher = await encrypt(args);
  await assertOwner(ownerId);assertFieldGeneration(ownerId,generation);
  const now = Date.now();
  const row: StoredQueue = {
    id,
    ownerId,
    projectId,
    responseId: args.p_id,
    createdAt: now,
    updatedAt: now,
    attempts: 0,
    nextAttemptAt: now,
    state: "pending",
    error: "",
    cipher,
  };
  const tx = value.transaction("queue", "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore("queue");
  if (!(await request(store.get(id)))) store.add(row);
  await done;
  changed();
}

async function queueRows(ownerId: string) {
  await assertOwner(ownerId);
  const value = await openDatabase();
  const tx = value.transaction("queue", "readonly");
  const rows = (await request(tx.objectStore("queue").getAll())) as StoredQueue[];
  await transactionDone(tx);
  return rows.filter((row) => row.ownerId === ownerId).sort((a, b) => a.createdAt - b.createdAt);
}

async function putQueue(row: StoredQueue) {
  await assertOwner(row.ownerId);
  const value = await openDatabase();
  const tx = value.transaction("queue", "readwrite"), done = transactionDone(tx);
  const store = tx.objectStore("queue");
  // A slower tab must never resurrect a copy another tab already acknowledged.
  const current = await request(store.get(row.id)) as StoredQueue | undefined;
  if (current && !current.recoveredAt) store.put(row);
  await done;
  changed();
}

export async function removeQueuedSurveySave(ownerId: string, requestId: string, responseId?: string | null) {
  const generation=fieldGeneration(ownerId);await assertOwner(ownerId);
  const value=await openDatabase();assertFieldGeneration(ownerId,generation);
  const tx=value.transaction(responseId?["queue","field_records"]:"queue","readwrite"),done=transactionDone(tx),store=tx.objectStore("queue");
  const current=await request(store.get(queueId(ownerId,requestId))) as StoredQueue|undefined;
  if(current?.ownerId===ownerId){
    if(responseId)tx.objectStore("field_records").put({id:`${ownerId}:receipt:${requestId}`,ownerId,kind:"receipt",key:requestId,updatedAt:Date.now(),responseId});
    store.delete(queueId(ownerId,requestId));
  }
  await done;changed();
}

export async function surveyQueueSummary(ownerId: string): Promise<SurveyQueueSummary> {
  await assertOwner(ownerId);
  const rows = await queueRows(ownerId);
  const attention = rows.filter((row) => row.state === "needs_attention").length;
  const now = Date.now();
  const backingOff = rows.filter((row) => row.state === "pending" && row.nextAttemptAt > now);
  return {
    total: rows.length,
    pending: rows.length - attention,
    attention,
    waiting: backingOff.length,
    backoffUntil: backingOff.length ? Math.min(...backingOff.map((row) => row.nextAttemptAt)) : null,
  };
}

export function fieldGeneration(ownerId:string){return window.localStorage?.getItem('fieldlance-device-generation:'+ownerId)||'0';}
export function assertFieldGeneration(ownerId:string,generation:string){if(fieldGeneration(ownerId)!==generation)throw new Error('Device data changed or was erased; reopen the workspace before continuing');}
export async function assertOwner(ownerId: string,erasing=false) {
  const rememberedBefore=offlineOwner();
  const cleanupAt=window.localStorage?.getItem('fieldlance-device-erasing:'+ownerId);
  if(!erasing&&cleanupAt&&Date.now()-Number(cleanupAt)<120000)throw new Error('Device data cleanup is in progress; wait before continuing');
  if (window.localStorage?.getItem("poem-field-locked") === "yes") throw new Error("Field device is locked; sign in again");
  if (!navigator.onLine && offlineOwner() === ownerId) return;
  if (!db) throw new Error("Supabase is not configured");
  const { data, error } = await db.auth.getSession();
  const remembered=offlineOwner();
  if(window.localStorage?.getItem("poem-field-locked")==="yes"||(rememberedBefore&&remembered!==rememberedBefore))throw new Error("Field device owner changed or device is locked");
  if (error || data.session?.user.id !== ownerId) throw new Error("Sign in with the survey owner's account first");
}

export async function attentionSurveyCopies(ownerId: string) {
  const generation=fieldGeneration(ownerId);
  await assertOwner(ownerId);assertFieldGeneration(ownerId,generation);
  const rows = await queueRows(ownerId);
  return rows.filter(row => row.state === "needs_attention").map(({cipher: _cipher, ...row}) => row);
}

export async function inspectAttentionSurvey(ownerId: string, id: string) {
  await assertOwner(ownerId);
  const row = (await queueRows(ownerId)).find(item => item.id === id && item.state === "needs_attention");
  if (!row) throw new Error("Failed survey copy is no longer available");
  const args = await decrypt<SaveArgs>(row.cipher);
  await assertOwner(ownerId);
  return args;
}

export async function recoverAttentionSurvey(ownerId: string, id: string) {
  const generation=fieldGeneration(ownerId);
  await assertOwner(ownerId);
  const row = (await queueRows(ownerId)).find(item => item.id === id && item.state === "needs_attention");
  // Old queue rows do not prove whether the server committed. Retry those
  // with their original request ID instead of creating a replacement.
  if (!row || (row.failureKind !== "rejected" && row.failureKind !== "consent_withdrawn")) throw new Error("Only a confirmed server rejection can be recovered for editing. Retry the original request first.");
  const args = await inspectAttentionSurvey(ownerId, id);
  const consent = args.p_consent as SurveyDeviceDraft["consent"];
  const draft: SurveyDeviceDraft = {
    person: args.p_person || "", household: args.p_household || "",
    name: args.p_name || "", birth: args.p_birth || "", householdLabel: args.p_household_label || "",
    answers: args.p_answers as Record<string, Json>,
    // A withdrawn-consent copy must be re-consented explicitly: the
    // recovered draft starts un-agreed so saving it is a fresh grant.
    consent: row.failureKind === "consent_withdrawn" ? { ...consent, agreed: false } : consent,
  };
  const cipher = await encrypt(draft);
  await assertOwner(ownerId);assertFieldGeneration(ownerId,generation);
  const value = await openDatabase();
  const tx = value.transaction(["drafts", "queue"], "readwrite"), done = transactionDone(tx);
  const queue = tx.objectStore("queue");
  const current = await request(queue.get(id)) as StoredQueue | undefined;
  if (!current || current.state !== "needs_attention" || current.recoveredAt) { await done; throw new Error("This copy has already been recovered or changed. Open its recovery draft instead."); }
  const store = tx.objectStore("drafts"), target = draftId(ownerId,row.projectId,row.responseId);
  const existing = await request(store.get(target));
  if (existing) { await done; throw new Error("An existing device draft must be reviewed or discarded in the survey form first. The failed copy is retained."); }
  store.add({id:target,ownerId,projectId:row.projectId,responseId:row.responseId,updatedAt:Date.now(),cipher});
  queue.put({...current,recoveredAt:Date.now()});
  await done;
  // Keep the rejected source until its owner explicitly discards it.
  changed();
  return { projectId:row.projectId, responseId:row.responseId };
}

export async function retryAttentionSurvey(ownerId: string, id: string) {
  await assertOwner(ownerId);
  const row = (await queueRows(ownerId)).find(item => item.id === id && item.state === "needs_attention");
  if (!row) throw new Error("Failed survey copy is no longer available");
  if (row.recoveredAt) throw new Error("This copy was recovered for editing. Review its draft instead of retrying the old request.");
  await assertOwner(ownerId);
  row.state="pending"; row.nextAttemptAt=0; row.error=""; row.attempts=0; delete row.failureKind;
  await putQueue(row); // Exact encrypted args and request UUID retained.
}

/**
 * Discard a needs_attention copy. An audit note is required and is
 * kept on-device (encrypted field record, no payload answers) with
 * the failure metadata, so a discard is never silent. The note and
 * the deletion commit in one transaction.
 */
export async function discardAttentionSurvey(ownerId: string, id: string, note: string) {
  await assertOwner(ownerId);
  const auditNote = note.trim().slice(0, 500);
  if (auditNote.length < 3) throw new Error("Add a short audit note explaining why this copy is being discarded.");
  const rows = await queueRows(ownerId);
  const existing = rows.find((item) => item.id === id && item.state === "needs_attention");
  if (!existing) throw new Error("Failed survey copy is no longer available");
  const cipher = await encrypt({
    note: auditNote,
    projectId: existing.projectId,
    responseId: existing.responseId,
    failureKind: existing.failureKind || null,
    attempts: existing.attempts,
    error: existing.error.slice(0, 500),
    createdAt: existing.createdAt,
    discardedAt: Date.now(),
  });
  await assertOwner(ownerId);
  const value=await openDatabase(), tx=value.transaction(["queue","field_records"],"readwrite"), done=transactionDone(tx);
  const store=tx.objectStore("queue"), row=await request(store.get(id)) as StoredQueue | undefined;
  if (row?.ownerId === ownerId && row.state === "needs_attention") {
    tx.objectStore("field_records").put({id:`${ownerId}:queue-discard-audit:${id}`,ownerId,kind:"queue-discard-audit",key:id,updatedAt:Date.now(),cipher});
    store.delete(id);
  }
  await done;
  changed();
}

/** Export one needs_attention copy as JSON for support/inspection. */
export async function exportAttentionSurvey(ownerId: string, id: string): Promise<string> {
  const rows = await queueRows(ownerId);
  const row = rows.find((item) => item.id === id && item.state === "needs_attention");
  if (!row) throw new Error("Failed survey copy is no longer available");
  const args = await inspectAttentionSurvey(ownerId, id);
  return JSON.stringify({
    exportedAt: new Date().toISOString(),
    projectId: row.projectId,
    responseId: row.responseId,
    failureKind: row.failureKind || null,
    attempts: row.attempts,
    error: row.error,
    createdAt: new Date(row.createdAt).toISOString(),
    request: args,
  }, null, 2);
}

export function definitiveSurveySaveError(error: { code?: string | null; status?: number | null; message?: string | null }) {
  return classifyQueueFailure(error).permanent;
}

export const CONSENT_WITHDRAWN_SAVE_MESSAGE =
  "Saved on the server, but this person's consent was withdrawn before the form synced, so consent was not re-granted. Reviewers see metadata only and approval is blocked. Obtain fresh consent, then recover this copy for editing and save again — or discard the device copy.";

/**
 * After a save commits, ask the server whether consent stands withdrawn
 * for the response (00940: a stale queued form no longer resurrects a
 * grant). Uses survey_response_detail (present since 00840), so this
 * degrades gracefully before the owner applies 00940 hosted. Throws on
 * transport/RPC failure so callers keep the queue copy pending and
 * replay the idempotent request instead of claiming silent success.
 */
export async function surveyConsentWithdrawn(responseId: string): Promise<boolean> {
  if (!db) throw new Error("Supabase is not configured");
  const { data, error } = await db.rpc("survey_response_detail", { p_id: responseId });
  if (error) throw error;
  return Boolean(data && typeof data === "object" && !Array.isArray(data)
    && (data as Record<string, unknown>).consent_withdrawn === true);
}

export async function markQueuedSurveyConsentWithdrawn(
  ownerId: string,
  requestId: string,
  responseId: string,
) {
  const rows = await queueRows(ownerId);
  const row = rows.find((item) => item.id === queueId(ownerId, requestId));
  if (!row) return;
  row.state = "needs_attention";
  row.failureKind = "consent_withdrawn";
  row.responseId = responseId;
  row.error = CONSENT_WITHDRAWN_SAVE_MESSAGE;
  row.updatedAt = Date.now();
  await putQueue(row);
}

function applyFailure(row: StoredQueue, error: { code?: string | null; status?: number | null; message?: string | null }, message: string) {
  const transition = nextQueueTransition(row.attempts, error, Date.now(), Math.random());
  row.state = transition.state;
  row.attempts = transition.attempts;
  row.nextAttemptAt = transition.nextAttemptAt;
  if (transition.failureKind) row.failureKind = transition.failureKind;
  else delete row.failureKind;
  row.error = (transition.state === "needs_attention"
    ? `${message} ${transition.reason}`
    : message).slice(0, 1000);
  row.updatedAt = Date.now();
}

export async function markQueuedSurveyAttention(
  ownerId: string,
  requestId: string,
  message: string,
) {
  const rows = await queueRows(ownerId);
  const row = rows.find((item) => item.id === queueId(ownerId, requestId));
  if (!row) return;
  row.state = "needs_attention";
  row.failureKind = "rejected";
  row.error = message.slice(0, 1000);
  row.updatedAt = Date.now();
  await putQueue(row);
}

export async function markQueuedSurveyPending(
  ownerId: string,
  requestId: string,
  message: string,
) {
  const rows = await queueRows(ownerId);
  const row = rows.find((item) => item.id === queueId(ownerId, requestId));
  if (!row) return;
  applyFailure(row, { message }, message);
  await putQueue(row);
}

async function syncQueueOnce(ownerId: string, force=false) {
  const generation=fieldGeneration(ownerId);
  if (!db || !navigator.onLine) return surveyQueueSummary(ownerId);
  // Queue first: with nothing due there is no work, so skip the
  // auth-server round trip (getUser) entirely. The 30s tick must be
  // free for the common empty-queue case.
  const rows = await queueRows(ownerId);
  if (!rows.some((row) => row.state === "pending" && (force || row.nextAttemptAt <= Date.now()))) return surveyQueueSummary(ownerId);
  const auth = await db.auth.getUser();
  if (auth.error || auth.data.user?.id !== ownerId) throw new Error("Sign in again as the survey owner before synchronization. Device copies are retained.");
  for (const row of rows) {
    if (row.state !== "pending" || (!force && row.nextAttemptAt > Date.now())) continue;
    try {
      await assertOwner(ownerId);
      let args: SaveArgs;
      try { args = await decrypt<SaveArgs>(row.cipher); }
      catch { row.state="needs_attention"; row.failureKind="unreadable"; row.error="This device copy cannot be decrypted. It has been retained; automatic retry is paused."; await assertOwner(ownerId);assertFieldGeneration(ownerId,generation);await putQueue(row); continue; }
      row.syncingAt=Date.now();await assertOwner(ownerId);assertFieldGeneration(ownerId,generation);await putQueue(row);
      if (Object.values((args.p_answers || {}) as Record<string,Json>).some(v=>typeof v === "string" && v.startsWith("local-file:"))) {

        // Bounded wait: a hung attachment RPC must not stall every
        // later queue item. On timeout this item backs off (and
        // eventually dead-letters); the pass continues with others.
        args=await Promise.race([
          prepareSurveyAttachments(ownerId,args),
          new Promise<never>((_,reject)=>setTimeout(()=>reject(new Error("Attachment preparation timed out; this copy will retry")),60_000)),
        ]);
        row.cipher=await encrypt(args);
        await assertOwner(ownerId);assertFieldGeneration(ownerId,generation);await putQueue(row); // Persist deterministic server references before any survey RPC.
      }
      await assertOwner(ownerId);
      row.syncingAt=Date.now();await assertOwner(ownerId);assertFieldGeneration(ownerId,generation);await putQueue(row);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      const result = await Promise.resolve(db.rpc("save_survey_response", args).abortSignal(controller.signal)).finally(() => clearTimeout(timer));
      await assertOwner(ownerId);
      delete row.syncingAt;
      if (result.error) {
        // Permanent failures dead-letter immediately; transient ones
        // back off and dead-letter after MAX_QUEUE_ATTEMPTS. Either
        // way the pass continues: one poison item never blocks others.
        applyFailure(row, result.error, friendlyError(result.error));
        await assertOwner(ownerId);assertFieldGeneration(ownerId,generation);await putQueue(row);
        continue;
      }
      if (!args.p_request_id) throw new Error("Queued survey request ID is missing");
      // 00940: a save that lands after a consent withdrawal is stored
      // redacted with the withdrawal standing. Surface needs_attention
      // instead of silently acknowledging it as synced. If this check
      // itself fails, the catch below keeps the copy pending; replay
      // is receipt-idempotent and re-checks.
      if (result.data && await surveyConsentWithdrawn(result.data)) {
        row.state = "needs_attention";
        row.failureKind = "consent_withdrawn";
        row.responseId = result.data;
        row.error = CONSENT_WITHDRAWN_SAVE_MESSAGE;
        row.updatedAt = Date.now();
        await assertOwner(ownerId);assertFieldGeneration(ownerId,generation);await putQueue(row);
        window.dispatchEvent(
          new CustomEvent("poem:survey-synced", {
            detail: { projectId: row.projectId, responseId: result.data, consentWithdrawn: true },
          }),
        );
        continue;
      }
      assertFieldGeneration(ownerId,generation);await removeQueuedSurveySave(ownerId, args.p_request_id, result.data);
      window.dispatchEvent(
        new CustomEvent("poem:survey-synced", {
          detail: { projectId: row.projectId, responseId: result.data },
        }),
      );
    } catch (error) {
      await assertOwner(ownerId);
      delete row.syncingAt;
      applyFailure(row, error as {code?:string;status?:number;message?:string}, friendlyError(error) || "Sync failed");
      await assertOwner(ownerId);assertFieldGeneration(ownerId,generation);await putQueue(row);
    }
  }
  return surveyQueueSummary(ownerId);
}

// 2.11 records share the existing nonextractable AES key; payloads remain owner scoped.
type FieldRecord = {id:string;ownerId:string;kind:string;key:string;updatedAt:number;cipher?:Cipher;responseId?:string};
export async function putFieldRecord(ownerId:string,kind:string,key:string,payload:unknown) {
  requestPersistentStorage();
  const generation=fieldGeneration(ownerId);
  await assertOwner(ownerId);
  const cipher=await encrypt(payload);await assertOwner(ownerId);assertFieldGeneration(ownerId,generation);
  const value=await openDatabase(),tx=value.transaction('field_records','readwrite');
  tx.objectStore('field_records').put({id:`${ownerId}:${kind}:${key}`,ownerId,kind,key,updatedAt:Date.now(),cipher});
  await transactionDone(tx);changed();
}
export async function fieldRecords<T>(ownerId:string,kind:string):Promise<{key:string;value:T;updatedAt:number}[]> {
  await assertOwner(ownerId);
  const value=await openDatabase(),tx=value.transaction('field_records','readonly');
  const rows=await request(tx.objectStore('field_records').getAll()) as FieldRecord[];
  await transactionDone(tx);
  const out=[];for(const row of rows.filter(r=>r.ownerId===ownerId&&r.kind===kind&&r.cipher))out.push({key:row.key,value:await decrypt<T>(row.cipher!),updatedAt:row.updatedAt});
  await assertOwner(ownerId);return out;
}
export async function deleteFieldRecord(ownerId:string,kind:string,key:string) {
  await assertOwner(ownerId);
  const value=await openDatabase(),tx=value.transaction('field_records','readwrite');
  tx.objectStore('field_records').delete(`${ownerId}:${kind}:${key}`);await transactionDone(tx);changed();
}
export async function fieldInventory(ownerId:string) {
  await assertOwner(ownerId);
  const value=await openDatabase(),tx=value.transaction(['queue','drafts','field_records'],'readonly');
  const done=transactionDone(tx);
  const [queue,drafts,records]=await Promise.all(['queue','drafts','field_records'].map(n=>request(tx.objectStore(n).getAll())));
  await done;await assertOwner(ownerId);
  return {
    queue:(queue as StoredQueue[]).filter(r=>r.ownerId===ownerId).map(({cipher:_,...r})=>({...r,status:r.state==='needs_attention'?'failed':r.syncingAt&&Date.now()-r.syncingAt<30000?'syncing':'queued'})),
    drafts:(drafts as StoredDraft[]).filter(r=>r.ownerId===ownerId).map(({cipher:_,...r})=>({...r,status:'saved locally'})),
    records:(records as FieldRecord[]).filter(r=>r.ownerId===ownerId).map(r=>({key:r.key,kind:r.kind,updatedAt:r.updatedAt})),
    receipts:(records as FieldRecord[]).filter(r=>r.ownerId===ownerId&&r.kind==='receipt').map(r=>({...r,status:'synchronized'})),
  };
}
export async function clearFieldReceipts(ownerId:string) {
  await assertOwner(ownerId);
  const value=await openDatabase(),tx=value.transaction('field_records','readwrite'),done=transactionDone(tx),store=tx.objectStore('field_records');
  const rows=await request(store.getAll()) as FieldRecord[];
  for(const r of rows)if(r.ownerId===ownerId&&r.kind==='receipt')store.delete(r.id);
  await done;changed();
}
export async function eraseOwnerFieldData(ownerId:string) {
  await assertOwner(ownerId,true);
  const value=await openDatabase(),tx=value.transaction(['queue','drafts','field_records'],'readwrite'),done=transactionDone(tx);
  for(const name of ['queue','drafts','field_records']){const store=tx.objectStore(name);const rows=await request(store.getAll()) as {id:string;ownerId:string}[];for(const r of rows)if(r.ownerId===ownerId)store.delete(r.id)}
  await done;changed();
}
export async function getFieldRecord<T>(ownerId:string,kind:string,key:string):Promise<T|null> {
  await assertOwner(ownerId);
  const value=await openDatabase(),tx=value.transaction('field_records','readonly');
  const row=await request(tx.objectStore('field_records').get(`${ownerId}:${kind}:${key}`)) as FieldRecord|undefined;
  await transactionDone(tx);
  if(!row?.cipher)return null;
  const result=await decrypt<T>(row.cipher);await assertOwner(ownerId);return result;
}
export async function putFieldRecords(ownerId:string,items:{kind:string;key:string;value:unknown}[]) {
  requestPersistentStorage();
  const generation=fieldGeneration(ownerId);
  await assertOwner(ownerId);
  const rows=await Promise.all(items.map(async item=>({id:`${ownerId}:${item.kind}:${item.key}`,ownerId,kind:item.kind,key:item.key,updatedAt:Date.now(),cipher:await encrypt(item.value)})));
  await assertOwner(ownerId);assertFieldGeneration(ownerId,generation);
  const value=await openDatabase(),tx=value.transaction('field_records','readwrite');
  for(const row of rows)tx.objectStore('field_records').put(row);
  await transactionDone(tx);changed();
}

const activeSyncs=new Map<string,Promise<SurveyQueueSummary>>();
export function syncSurveyQueue(ownerId:string,force=false):Promise<SurveyQueueSummary> {
 const existing=activeSyncs.get(ownerId);if(existing)return existing;
 const run=()=>syncQueueOnce(ownerId,force);
 const pending=(async()=>navigator.locks?await navigator.locks.request('poem-field-sync:'+ownerId,run):await run())().finally(()=>activeSyncs.delete(ownerId));
 activeSyncs.set(ownerId,pending);return pending;
}
