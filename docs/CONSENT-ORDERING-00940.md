# Consent ordering — migration 00940

Migration: `20261013000940_survey_consent_ordering.sql`
(head 00940, 123 migrations). Source: offline-sync audit 2026-12-28,
HIGH B1 (and the B6 withdraw/save race).

## Problem

`save_survey_response_v21` (final in 00840) never checked
`survey_consent_withdrawn`. Its grant-suppression inserted a fresh
`granted` consent-ledger row after a withdrawal, so a form queued
offline before the subject withdrew re-granted consent on sync —
lifting 00840 reviewer redaction and the approval block with no new
consent event. Sync args carried no capture time, so the server
could not distinguish a stale queued form from a fresh re-consent.

## Fix

- The client stamps `p_consent.consent_captured_at` when the collector
  submits the form (`SurveyForm`); queued args freeze that stamp.
- In the save path, when the latest `survey_participation` ledger
  event for the person is `withdrawn`:
  - Capture strictly after the withdrawal (and not more than
    5 minutes in the future) is an explicit fresh re-consent: the
    grant is recorded normally, annotated
    `reconsent_after_withdrawal` in the ledger detail.
  - Capture at/before the withdrawal, or a missing/invalid/legacy
    stamp (pre-00940 queue rows, future-dated beyond the skew
    bound): the withdrawal stands. No `granted` row is inserted.
    The response is still saved and stays metadata-only/redacted
    for reviewers with approval blocked (00840 semantics, keyed off
    the unchanged latest ledger event). The stored consent snapshot
    records `consent_captured_at` and `consent_withdrawal_stands`,
    and the save is audited as `survey_save_consent_withdrawn`
    (`grant_suppressed: true`).
- Normal saves with no withdrawal are unchanged, including grant
  suppression on duplicate edits. Receipt/fingerprint idempotency is
  untouched: replaying the same queued request returns the original
  response without re-running the save body.
- `withdraw_survey_consent` and the save grant path take the same
  per-person advisory transaction lock before reading the latest
  ledger event, so withdraw-vs-save and double-withdraw order is
  lock order, not a race.
- Client: after a save commits, sync (and the online save path)
  checks `consent_withdrawn` via `survey_response_detail`. A
  saved-but-withdrawn result becomes a `needs_attention` device copy
  (`failureKind: "consent_withdrawn"`) with an honest message — not
  silent success, and the Synced label stays truthful. Recovering
  that copy for editing starts the draft un-agreed, so saving it
  again requires explicitly obtaining fresh consent. If the check
  itself fails, the copy stays pending and the idempotent replay
  re-checks.

## Pre-push behaviour

00940 is repo-only until the owner applies it hosted
(`supabase db push`). The deployed frontend degrades gracefully
before that: `consent_captured_at` is an extra `p_consent` key the
old server ignores, and the needs_attention surfacing reads
`consent_withdrawn` from `survey_response_detail` (present since
00840). The server-side protection activates only once 00940 is
applied; until then a stale queued form can still resurrect consent
on the hosted database.

## Residuals

- `consent_captured_at` is a collector-device claim, like the
  agreed/method attestation itself. A collector falsely claiming a
  fresh post-withdrawal capture is indistinguishable from a genuine
  re-consent. This closes accidental stale-queue and
  legacy/missing-stamp resurrection, not deliberate false attestation.
- Device clocks skewed more than 5 minutes fast will have genuine
  re-consents treated as withdrawal-stands (fail-safe; recover and
  re-save after correcting the clock).
- There is still no offline withdrawal queue: withdrawal remains
  online-only (audit B1 second half), and withdrawal scope remains
  person-global across projects (audit B6).
- Real GPS/ID/money remain OFF.

## Tests

`scripts/test-consent-ordering-00940.mjs` (7 scenarios, in `npm test`
as `test:consent-ordering-00940`): normal online save unchanged;
withdraw-then-sync stale queued form saved redacted with no granted
row, approval blocked and audit recorded; idempotent replay; legacy
missing stamp; explicit fresh grant after withdrawal unblocks
approval; future/invalid stamps and stale new-response-for-person
do not resurrect; client wiring. `test-survey-h1h2` re-consent
expectation updated to the fresh-stamp semantics.
