// Poison-item dead-letter + SW recovery/update (offline audit B2/C1/C2,
// storage.persist slice of A2). Pure policy transitions run for real;
// SW fetch behaviour is exercised against the built worker in
// test-field-worker211 (runs in every build). Wiring is asserted here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MAX_QUEUE_ATTEMPTS,
  classifyQueueFailure,
  nextQueueTransition,
  queueRetryDelayMs,
} from '../src/features/surveys/queuePolicy.ts';

let passed = 0;
const ok = (name, fn) => { fn(); passed += 1; console.log(`PASS ${name}`); };
const read = (path) => readFileSync(path, 'utf8');

ok('permanent failures dead-letter immediately', () => {
  for (const error of [
    { code: 'FL_HASH_MISMATCH', message: 'Attachment hash mismatch flagged' },
    { message: 'Attachment hash mismatch flagged; evidence is quarantined' },
    { code: 'FL_ATTACHMENT_MISSING' },
    { code: 'PGRST202', message: 'Could not find the function' },
    { status: 401 }, { status: 403 }, { code: '42501' },
  ]) {
    const t = nextQueueTransition(0, error, 1000);
    assert.equal(t.state, 'needs_attention', JSON.stringify(error));
    assert.equal(t.attempts, 1);
    assert.equal(t.nextAttemptAt, 0);
  }
  assert.equal(classifyQueueFailure({ code: 'P0001' }).failureKind, 'rejected');
  assert.equal(classifyQueueFailure({ code: '23505' }).failureKind, 'rejected');
  assert.equal(classifyQueueFailure({ code: 'FL_HASH_MISMATCH' }).failureKind, 'permanent');
});

ok('transient failures back off bounded, then dead-letter', () => {
  let attempts = 0;
  const delays = [];
  for (let i = 0; i < MAX_QUEUE_ATTEMPTS; i += 1) {
    const t = nextQueueTransition(attempts, { status: 503, message: 'unavailable' }, 0);
    attempts = t.attempts;
    if (t.state === 'pending') delays.push(t.nextAttemptAt);
    else {
      assert.equal(i, MAX_QUEUE_ATTEMPTS - 1);
      assert.equal(t.failureKind, 'dead_letter');
      assert.match(t.reason, /automatic retry has paused/);
    }
  }
  assert.equal(attempts, MAX_QUEUE_ATTEMPTS);
  assert.ok(delays.every((d, i) => i === 0 || d >= delays[i - 1]), 'backoff non-decreasing');
  assert.ok(queueRetryDelayMs(99) <= 300_000 * 1.25, 'backoff capped');
  assert.ok(queueRetryDelayMs(1, 1) > queueRetryDelayMs(1, 0), 'jitter applied');
  assert.equal(classifyQueueFailure({ status: 500 }).permanent, false);
  assert.equal(classifyQueueFailure(null).permanent, false);
});

ok('store applies policy, resets attempts on retry, audits discard, exports', () => {
  const store = read('src/features/surveys/offlineSurveyStore.ts');
  assert.match(store, /applyFailure\(row, result\.error/);
  assert.match(store, /applyFailure\(row, error as/);
  assert.match(store, /row\.attempts=0; delete row\.failureKind/);
  assert.match(store, /discardAttentionSurvey\(ownerId: string, id: string, note: string\)/);
  assert.match(store, /queue-discard-audit/);
  assert.match(store, /export async function exportAttentionSurvey/);
  assert.match(store, /Attachment preparation timed out/);
  // storage.persist() on download/enqueue/draft, not only a manual button
  assert.match(store, /export function requestPersistentStorage/);
  assert.ok((store.match(/requestPersistentStorage\(\);/g) || []).length >= 4);
  const attachments = read('src/features/surveys/fieldAttachments.ts');
  assert.match(attachments, /code:'FL_HASH_MISMATCH'/);
  assert.match(attachments, /code:'FL_ATTACHMENT_MISSING'/);
});

ok('recovery UI: retry, export, inspect, discard with audit note', () => {
  const ui = read('src/features/surveys/SurveySyncStatus.tsx');
  assert.match(ui, /Retry original request/);
  assert.match(ui, /Export copy \(JSON\)/);
  assert.match(ui, /View saved answers/);
  assert.match(ui, /ReasonDialog/);
  assert.match(ui, /Audit note \(required\)/);
  assert.match(ui, /never block other queued surveys/);
  assert.match(ui, /if\(navigator\.onLine\)void sync\(\)/); // enqueue triggers sync
});

ok('SW builder: cache-miss network fallback, recovery page, explicit activation', () => {
  const builder = read('scripts/build-field-worker.mjs');
  assert.match(builder, /Cache-miss self-heal/);
  assert.match(builder, /fetch\('\/index\.html'\)/);
  assert.match(builder, /Do not clear site data or browser storage/);
  assert.match(builder, /SKIP_WAITING/);
  assert.doesNotMatch(builder, /event\.waitUntil\(self\.skipWaiting/);
});

ok('update prompt in main shell with listeners, safe point, forced refresh', () => {
  const prompt = read('src/app/ServiceWorkerUpdate.tsx');
  assert.match(prompt, /poem:field-update/);
  assert.match(prompt, /poem:field-cache-failed/);
  assert.match(prompt, /flushActiveDraft/);
  assert.match(prompt, /syncSurveyQueue\(owner, true\)/);
  assert.match(prompt, /UPDATE_FORCE_AFTER_MS/);
  assert.match(prompt, /do not clear site data/i);
  assert.match(prompt, /SKIP_WAITING/);
  const app = read('src/app/App.tsx');
  assert.ok((app.match(/<ServiceWorkerUpdate\/>/g) || []).length >= 2, 'prompt in field + main shell');
  const main = read('src/main.tsx');
  assert.match(main, /reg\.update\(\)/);
  assert.match(main, /controllerchange/);
  assert.match(main, /30\*60\*1000/);
});

ok('installed claim checks the cache actually exists', () => {
  const status = read('src/features/surveys/OfflineShellStatus.tsx');
  assert.match(status, /caches\.keys\(\)/);
  assert.match(status, /shellCached/);
  assert.match(status, /Do not clear site data/);
});

console.log(`${passed} dead-letter/SW tests passed`);
