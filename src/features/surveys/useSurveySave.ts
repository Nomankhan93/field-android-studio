import { useRef, useState } from "react";
import { db } from "../../lib/supabase/client";
import type { Database } from "../../lib/supabase/database.types";
import {
  assertOwner,
  definitiveSurveySaveError,
  enqueueSurveySave,
  CONSENT_WITHDRAWN_SAVE_MESSAGE,
  markQueuedSurveyAttention,
  markQueuedSurveyConsentWithdrawn,
  markQueuedSurveyPending,
  surveyConsentWithdrawn,
  removeQueuedSurveySave,
} from "./offlineSurveyStore";
import {friendlyError} from "../../lib/observability";


type Args = Database["public"]["Functions"]["save_survey_response"]["Args"];

/**
 * Survey saves use a write-ahead encrypted device queue. The same request UUID
 * is reused until the server confirms the transaction, including after reloads.
 */
export function useSurveySave(
  ownerId: string,
  onSaved: () => void | Promise<void>,
  onQueued: () => void | Promise<void>,
) {
  const request = useRef<Args | null>(null),
    inFlight = useRef(false),
    settled = useRef(false);
  const [saving, setSaving] = useState(false),
    [uncertain, setUncertain] = useState(false),
    [queued, setQueued] = useState(false),
    [error, setError] = useState("");

  async function send(args?: Omit<Args, "p_request_id">) {
    if (inFlight.current || settled.current) return;
    if (!request.current) {
      if (!args) return;
      request.current = structuredClone({
        ...args,
        p_request_id: crypto.randomUUID(),
      });
    }
    const current = request.current;
    const requestId = current.p_request_id;
    if (!requestId) throw new Error("Survey request ID is required");
    inFlight.current = true;
    setSaving(true);
    setError("");
    setQueued(false);
    let durable = false;
    let callbackStarted = false;
    const notifyQueued = async () => { settled.current = true; callbackStarted = true; await onQueued(); };
    try {
      if (!db) throw Error("Supabase is not configured");
      await assertOwner(ownerId);
      try {
        await enqueueSurveySave(ownerId, current);
        durable = true;
      } catch (storageError) {
        if (!navigator.onLine) throw storageError;
      }

      if (!navigator.onLine || Object.values((current.p_answers || {}) as Record<string,unknown>).some(v=>typeof v === "string" && v.startsWith("local-file:"))) {
        if(!durable)throw Error("Device storage is required before syncing local attachments");
        request.current = null;
        setUncertain(false);
        setQueued(true);
        await notifyQueued();
        return;
      }

      if (!db) throw Error("Supabase is not configured");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      try {
        const result = await db
          .rpc("save_survey_response", current)
          .abortSignal(controller.signal);
        if (result.error) {
          if (definitiveSurveySaveError(result.error)) {
            if (durable)
              await markQueuedSurveyAttention(ownerId, requestId, friendlyError(result.error));
            request.current = null;
            setUncertain(false);
            throw result.error;
          }
          if (durable) {
            await markQueuedSurveyPending(ownerId, requestId, friendlyError(result.error));
            request.current = null;
            setUncertain(false);
            setQueued(true);
            await notifyQueued();
            return;
          }
          setUncertain(true);
          throw result.error;
        }
        // 00940: saved-but-withdrawn is not silent success. Keep the
        // device copy as needs_attention and tell the collector fresh
        // consent is required. A failed check falls through to the
        // pending/queued path below via the outer catch (durable copy
        // retained, receipt replay re-checks on sync).
        if (result.data && await surveyConsentWithdrawn(result.data)) {
          if (durable) await markQueuedSurveyConsentWithdrawn(ownerId, requestId, result.data);
          request.current = null;
          setUncertain(false);
          settled.current = true;
          callbackStarted = true;
          setError(CONSENT_WITHDRAWN_SAVE_MESSAGE);
          return;
        }
        if (durable) await removeQueuedSurveySave(ownerId, requestId, result.data);
        request.current = null;
        setUncertain(false);
        settled.current = true;
        callbackStarted = true;
        await onSaved();
      } finally {
        clearTimeout(timer);
      }
    } catch (e) {
      if (callbackStarted) { setError("Survey save state retained; refresh the workspace. " + (friendlyError(e) || "")); return; }
      if (durable && request.current) {
        await markQueuedSurveyPending(ownerId, requestId, friendlyError(e) || "No confirmed response received.");
        request.current = null;
        setUncertain(false);
        setQueued(true);
        try { await notifyQueued(); } catch { /* Save is already durable; do not resubmit. */ }
      } else if (request.current) {
        setUncertain(true);
      }
      setError(friendlyError(e) || "No confirmed response received.");
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }
  return { send, saving, uncertain, queued, error };
}
