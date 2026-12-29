# Poison-item dead-letter + SW recovery/update

Closes offline-sync audit HIGH 4 (B2), 5 (C1), 6 (C2), plus the
`storage.persist()` slice of HIGH 2 (A2). Frontend/service-worker
only; no migration, no hosted mutation. Real GPS/ID/money remain OFF.
Device-trust PIN (A1) is a separate owner decision, not in scope.

## Dead-letter (`src/features/surveys/queuePolicy.ts`)

- Permanent failures move to `needs_attention` on the first attempt:
  server rejection codes (P0001, 22\*, 23\*, 42501, 40001, 40P01),
  PGRST202 (stale-shell RPC contract), 401/403, and client-raised
  `FL_HASH_MISMATCH` / `FL_ATTACHMENT_MISSING` /
  `FL_ATTACHMENT_MISMATCH` (hash mismatch previously threw a codeless
  error and retried every 5 minutes forever).
- Transient failures retry with bounded exponential backoff
  (5s→5min cap, +25% jitter) and dead-letter to `needs_attention`
  after 8 attempts (`failureKind: dead_letter`).
- The sync pass always continues past a failed item, attachment
  preparation has a 60s bound, and enqueue triggers a sync pass, so
  one poison item cannot head-of-line block the queue.
- Recovery UI (`SurveySyncStatus`): retry original request (attempts
  reset, same request UUID), recover for editing (rejected /
  consent-withdrawn only, unchanged), view saved answers, export
  JSON, and discard only with a required audit note. The note +
  failure metadata (no answers) are kept as an encrypted on-device
  `queue-discard-audit` record, committed in the same transaction as
  the deletion. Pending items cannot be discarded.

## SW cache-miss self-heal (`scripts/build-field-worker.mjs`)

- Navigation cache-miss falls back to network `fetch('/index.html')`
  and repopulates the precache — never blank while online.
- Cache-miss while offline serves a 503 recovery page stating the
  encrypted queue is preserved and instructing the user **not** to
  clear site data (the previous only-recovery destroyed the queue).
- Asset cache-miss likewise falls back to network and repopulates.
- `OfflineShellStatus` now verifies the precache exists before
  claiming "installed".

## SW update (`src/app/ServiceWorkerUpdate.tsx`, `src/main.tsx`)

- Update prompt in the main shell and field workspace; listeners for
  `poem:field-update` / `poem:field-cache-failed` (previously none).
- Periodic `registration.update()` (30 min, on reconnect, on tab
  visible); waiting worker detected on registration too.
- Apply = flush active draft → attempt queue sync (safe point) →
  `SKIP_WAITING` → reload once on `controllerchange`. Unsynced copies
  stay encrypted in IndexedDB through the update; copy says so.
- "Later" snoozes 4h. After an update has waited 24h it applies
  automatically when the tab is hidden, so a stale shell cannot run
  indefinitely against new RPC contracts.

## storage.persist() (A2 cheap slice)

Requested automatically (once per session, fire-and-forget) on
project download, attachment staging, draft save, and queue enqueue.
The Device tab surfaces `persisted()` honestly. This reduces
eviction risk; it does not protect against manual clear-site-data,
and no copy instructs that.

## Tests

- `scripts/test-dead-letter-sw.mjs` — policy transitions + wiring.
- `scripts/test-offline-recovery276.mjs` — runtime: bounded attempts
  → dead-letter, later item syncs past poison, export, retry resets
  attempts, hash-mismatch permanent on attempt 1, discard audit note.
- `scripts/test-field-worker211.mjs` (every build) — cache-miss
  network fallback + repopulation, offline recovery page, asset
  self-heal, explicit SKIP_WAITING only.

Residuals: real-browser SW update/eviction behaviour unverified;
attendance queue keeps its existing failed-state/manual-retry model;
key canary and user-bound key wrapping (rest of A1/A2) not in scope.
