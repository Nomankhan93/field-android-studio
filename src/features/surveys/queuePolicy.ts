// Poison-item policy for the encrypted survey queue (offline audit B2).
// Pure and dependency-free so the transitions are unit-tested directly.
//
// A queued save may fail three ways:
//  - permanent: the server state can never accept this exact request
//    (validation/rejection codes, attachment hash mismatch, missing
//    attachment bytes, unknown RPC after a contract change, auth
//    rejected). Retrying unchanged is futile, so the item moves to
//    needs_attention immediately for a human decision.
//  - transient: network/timeout/5xx. Retried with bounded exponential
//    backoff; after MAX_QUEUE_ATTEMPTS consecutive failures the item
//    dead-letters to needs_attention instead of retrying forever.
//  - success: acknowledged and removed (handled by the store).
// Either way the item stops blocking the rest of the queue: the sync
// pass always continues with the next pending item, and a
// needs_attention item is skipped until its owner retries (attempts
// reset), recovers, exports, or discards it with an audit note.

export const MAX_QUEUE_ATTEMPTS = 8;

export type QueueFailureKind =
  | "rejected"
  | "permanent"
  | "dead_letter"
  | "unreadable"
  | "consent_withdrawn";

export type QueueFailure = {
  permanent: boolean;
  failureKind: QueueFailureKind;
  reason: string;
};

type ErrorLike = {
  code?: string | null;
  status?: number | null;
  message?: string | null;
};

// Server codes that will reject this exact request every time:
// raise_exception, data exception (22*), integrity constraint (23*),
// insufficient privilege, serialization/deadlock victims that the RPC
// already resolved against this payload, and PGRST202 (RPC missing
// after a contract change — the stale shell must update, not retry).
const PERMANENT_CODE = /^(P0001|PGRST202|22\w{3}|23\w{3}|42501|40001|40P01)$/;
// Client-raised permanent conditions (fieldAttachments).
const PERMANENT_CLIENT_CODE = /^FL_(HASH_MISMATCH|ATTACHMENT_MISSING|ATTACHMENT_MISMATCH)$/;

export function classifyQueueFailure(error: ErrorLike | null | undefined): QueueFailure {
  const code = String(error?.code || "");
  const message = String(error?.message || "");
  if (PERMANENT_CLIENT_CODE.test(code) || /hash mismatch/i.test(message)) {
    return {
      permanent: true,
      failureKind: "permanent",
      reason:
        "This copy can never sync unchanged (attachment integrity check failed). Export or inspect it, then discard it with a note or re-collect the attachment.",
    };
  }
  if (code === "PGRST202" || error?.status === 404 && /function|rpc/i.test(message)) {
    return {
      permanent: true,
      failureKind: "permanent",
      reason:
        "The server no longer accepts this app version's request. Update the app, then retry the original request.",
    };
  }
  if (error?.status === 401 || error?.status === 403 || code === "42501") {
    return {
      permanent: true,
      failureKind: "permanent",
      reason:
        "The server rejected this account's access for this copy. Sign in as the owner with current access, then retry the original request.",
    };
  }
  if (PERMANENT_CODE.test(code)) {
    return {
      permanent: true,
      failureKind: "rejected",
      reason: "The server rejected this copy. Recover it for editing, export it, or discard it with a note.",
    };
  }
  return {
    permanent: false,
    failureKind: "dead_letter",
    reason: "Sync kept failing, so automatic retry has paused. Check connectivity and retry the original request.",
  };
}

/** Bounded exponential backoff with deterministic jitter input (0..1). */
export function queueRetryDelayMs(attempts: number, jitter = 0): number {
  const base = Math.min(300_000, 5_000 * 2 ** Math.min(Math.max(attempts, 0), 6));
  const boundedJitter = Math.min(1, Math.max(0, jitter));
  return Math.round(base * (1 + boundedJitter * 0.25));
}

export type QueueTransition = {
  state: "pending" | "needs_attention";
  attempts: number;
  nextAttemptAt: number;
  failureKind?: QueueFailureKind;
  reason: string;
};

/**
 * Decide the next state after one failed attempt. `attempts` is the
 * count before this failure; the returned count includes it.
 */
export function nextQueueTransition(
  attempts: number,
  error: ErrorLike | null | undefined,
  now: number,
  jitter = 0,
): QueueTransition {
  const failure = classifyQueueFailure(error);
  const nextAttempts = attempts + 1;
  if (failure.permanent || nextAttempts >= MAX_QUEUE_ATTEMPTS) {
    return {
      state: "needs_attention",
      attempts: nextAttempts,
      nextAttemptAt: 0,
      failureKind: failure.permanent ? failure.failureKind : "dead_letter",
      reason: failure.reason,
    };
  }
  return {
    state: "pending",
    attempts: nextAttempts,
    nextAttemptAt: now + queueRetryDelayMs(nextAttempts, jitter),
    reason: failure.reason,
  };
}
