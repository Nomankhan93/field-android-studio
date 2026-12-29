import { useCallback, useEffect, useRef, useState } from "react";
import { flushActiveDraft } from "../features/surveys/activeDraft";
import { offlineOwner } from "../features/surveys/fieldOwner";
import { reportDiagnostic } from "../lib/observability";

// Main-shell service-worker update prompt (offline audit C2) and
// cache-failure notice (C1). Previously poem:field-update /
// poem:field-cache-failed had no listeners and a stale shell could
// run against a new API indefinitely.
//
// Safety contract:
// - The encrypted queue/drafts live in IndexedDB, which a service
//   worker update and reload do not touch. Copy says so explicitly
//   and never instructs clearing site data.
// - Applying an update first flushes the active draft and attempts a
//   queue sync (sync safe point). If copies remain unsynced the user
//   is told they stay on-device; updating is still safe for them.
// - "Later" snoozes for 4 hours. After an update has waited 24 hours
//   it applies automatically at the next safe point (tab hidden, or
//   a sync that leaves nothing pending) so a stale shell cannot run
//   indefinitely against new RPC contracts.

const UPDATE_SINCE_KEY = "fieldlance-sw-update-since";
const SNOOZE_UNTIL_KEY = "fieldlance-sw-update-snooze-until";
const APPLIED_KEY = "fieldlance-sw-update-applied";
export const UPDATE_SNOOZE_MS = 4 * 60 * 60 * 1000;
export const UPDATE_FORCE_AFTER_MS = 24 * 60 * 60 * 1000;

export function updateIsForced(since: number | null, now: number): boolean {
  return since !== null && now - since >= UPDATE_FORCE_AFTER_MS;
}

type Phase = "idle" | "waiting" | "cache-failed" | "applying";

export function ServiceWorkerUpdate() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [notice, setNotice] = useState("");
  const [snoozed, setSnoozed] = useState(
    () => Number(localStorage.getItem(SNOOZE_UNTIL_KEY) || 0) > Date.now(),
  );
  const applyingRef = useRef(false);

  const checkRegistration = useCallback(async () => {
    if (!("serviceWorker" in navigator) || import.meta.env.DEV) return;
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      if (reg?.waiting) {
        if (!localStorage.getItem(UPDATE_SINCE_KEY)) {
          localStorage.setItem(UPDATE_SINCE_KEY, String(Date.now()));
        }
        setPhase((current) => (current === "applying" ? current : "waiting"));
      }
    } catch (error) {
      reportDiagnostic("service_worker", error, { operation: "update_check", online: navigator.onLine });
    }
  }, []);

  const applyUpdate = useCallback(async () => {
    if (applyingRef.current) return;
    applyingRef.current = true;
    setPhase("applying");
    setNotice("Preparing update — protecting drafts and syncing queued copies first…");
    try {
      await flushActiveDraft().catch(() => undefined);
      const owner = offlineOwner();
      if (owner && navigator.onLine) {
        // Dynamic import keeps the offline store out of the landing bundle.
        const store = await import("../features/surveys/offlineSurveyStore");
        const summary = await store.syncSurveyQueue(owner, true).catch(() => null);
        if (summary && summary.pending > 0) {
          setNotice(
            `${summary.pending} queued ${summary.pending === 1 ? "copy" : "copies"} could not sync yet. They stay encrypted on this device through the update and will retry after reload.`,
          );
        }
      }
      const reg = await navigator.serviceWorker.getRegistration("/");
      if (reg?.waiting) {
        sessionStorage.setItem(APPLIED_KEY, "yes");
        localStorage.removeItem(UPDATE_SINCE_KEY);
        localStorage.removeItem(SNOOZE_UNTIL_KEY);
        reg.waiting.postMessage({ type: "SKIP_WAITING" });
        // controllerchange in main.tsx reloads once the new worker
        // controls the page. Fallback if it never fires:
        window.setTimeout(() => window.location.reload(), 5000);
      } else {
        window.location.reload();
      }
    } catch (error) {
      applyingRef.current = false;
      setPhase("waiting");
      reportDiagnostic("service_worker", error, { operation: "apply_update", online: navigator.onLine });
      setNotice("The update could not be applied yet. Your device copies are unchanged; try again when connected.");
    }
  }, []);

  useEffect(() => {
    const onUpdate = () => void checkRegistration();
    const onCacheFailed = () =>
      setPhase((current) => (current === "applying" || current === "waiting" ? current : "cache-failed"));
    window.addEventListener("poem:field-update", onUpdate);
    window.addEventListener("poem:field-cache-failed", onCacheFailed);
    void checkRegistration();
    const timer = window.setInterval(() => void checkRegistration(), 60_000);
    return () => {
      window.removeEventListener("poem:field-update", onUpdate);
      window.removeEventListener("poem:field-cache-failed", onCacheFailed);
      window.clearInterval(timer);
    };
  }, [checkRegistration]);

  // Forced refresh after the grace period, at a safe point only:
  // tab hidden (no active editing) — draft flush + sync still run.
  useEffect(() => {
    if (phase !== "waiting") return;
    const since = Number(localStorage.getItem(UPDATE_SINCE_KEY) || 0) || null;
    if (!updateIsForced(since, Date.now())) return;
    const onHidden = () => {
      if (document.visibilityState === "hidden") void applyUpdate();
    };
    document.addEventListener("visibilitychange", onHidden);
    return () => document.removeEventListener("visibilitychange", onHidden);
  }, [phase, applyUpdate]);

  if (phase === "idle") return null;
  if (phase === "waiting" && snoozed) return null;

  const forced =
    phase === "waiting" &&
    updateIsForced(Number(localStorage.getItem(UPDATE_SINCE_KEY) || 0) || null, Date.now());

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: "fixed",
        insetInline: "1rem",
        bottom: "1rem",
        zIndex: 60,
        maxWidth: "34rem",
        marginInline: "auto",
        padding: "1rem",
        borderRadius: "0.75rem",
        background: "var(--fl-surface, #fff)",
        color: "inherit",
        boxShadow: "0 8px 32px rgba(0,0,0,0.25)",
        border: "1px solid rgba(0,0,0,0.15)",
      }}
    >
      {phase === "cache-failed" ? (
        <>
          <strong>Offline app files could not be installed.</strong>
          <p>
            Stay online and reload once before field use. Your unsynced copies stay encrypted on
            this device — do not clear site data, as that would delete them.
          </p>
          <button type="button" onClick={() => window.location.reload()}>
            Reload now
          </button>{" "}
          <button type="button" onClick={() => setPhase("idle")}>
            Dismiss
          </button>
        </>
      ) : (
        <>
          <strong>A FieldLance update is ready.</strong>
          <p>
            {forced
              ? "This device has run the previous version for over a day, so the update will apply at the next safe point to stay compatible with the server. "
              : ""}
            Updating reloads the app after protecting drafts and attempting sync. Unsynced copies
            remain encrypted on this device and are not deleted.
          </p>
          {notice && <p>{notice}</p>}
          <button type="button" disabled={phase === "applying"} onClick={() => void applyUpdate()}>
            {phase === "applying" ? "Updating…" : "Sync & update now"}
          </button>{" "}
          {!forced && phase !== "applying" && (
            <button
              type="button"
              onClick={() => {
                localStorage.setItem(SNOOZE_UNTIL_KEY, String(Date.now() + UPDATE_SNOOZE_MS));
                setSnoozed(true);
              }}
            >
              Later
            </button>
          )}
        </>
      )}
    </div>
  );
}
