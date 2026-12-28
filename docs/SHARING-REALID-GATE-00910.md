# Sharing retirement + real-ID server gate — migration 00910

Migration: `20261013000910_sharing_retirement_real_id_server_gate.sql`
(head 00910, 120 migrations). Source: volunteers audit 2026-12-28
(V-2/V-3/V-5), owner-approved 2026-12-28. Repo-only until the owner
applies it hosted (`supabase db push`); the frontend already hides
both surfaces, so it degrades gracefully before that. Real GPS/ID/
money OFF, 2.46 not started, 2.45 exit gate unchanged.

## What changes

- **Permanent profile sharing retired server-side.**
  `set_profile_sharing` refuses grant and revoke with a clear retired
  message. Legacy `profile_shares` rows are **inert, not deleted**:
  `ngo_profile_access`, the 00900 `profile_access_tier`, and the
  organizations read policy no longer honor them. Organization access
  follows current application / invitation / assignment / survey /
  membership relationships only. Shortlist and invitation refusal
  messages no longer mention a "profile grant". No UI used the RPC.
- **Real-ID intake server-enforced OFF.** New
  `app_private.platform_intake_flags` row `real_id_intake=false`
  (matches client `REAL_ID_INTAKE_ENABLED=false`). While off, the
  server refuses: identity-kind `begin_document_upload` /
  `finish_document_upload`, `submit_identity_for_review` (self,
  reviewer, worker or beneficiary), and `review_identity` (verify or
  reject). Withdraw, revoke, expiry, queue and duplicate-check stay
  open; non-identity document quarantine is unchanged; synthetic
  records already stored are untouched.
- **Owner-only flip.** No authenticated/anon grant and RLS deny-all on
  the flag table; only the database owner (deliberate migration/SQL)
  or service role can change it. A change requires a new recorded
  reason and writes an `audit_events` row
  (`real_id_intake_flag_changed`, previous/new value, reason, actor).
  Enabling intake also requires flipping the client flag in the same
  change and the owner's D-245-5 decision.
- **Consent minimal wiring.** Latest-event withdrawal of
  `identity_verification` or `document_processing` consent blocks
  identity intake (upload, submit, and verification; rejection of a
  pending record remains possible while intake is enabled).
  `document_processing` withdrawal also blocks new volunteer document
  uploads. Re-granting consent unblocks. (`data_sharing` withdrawal
  has nothing left to revoke once sharing is retired;
  `communications` wiring remains open, audit V-5.)
- **Frontend.** The identity document kind is no longer offered while
  intake is off, and the identity submit/review forms are hidden
  (status, withdraw and revoke remain). Copy states intake is OFF on
  the server.

## Graceful degradation before `db push`

The deployed frontend works against the pre-00910 hosted database:
it never calls `set_profile_sharing`, never offers the identity
kind, and never shows identity submit/review while the client flag
is false. Until the owner pushes 00910, however, the hosted server
still honors legacy shares and still accepts identity
submission/review from a direct API caller — the server fix is the
migration. Push promptly.

## Residual limits

- Legacy `profile_shares` rows remain readable history (own/admin/
  NGO-admin select) but grant nothing; deleting them is a separate
  owner decision. Shortlist notes created under a relationship are
  the NGO's own record and are not auto-cleared when a relationship
  ends.
- Identity-kind quarantine release is not gated (so an owner can
  still release/download their own legacy document); submission and
  review gates block verification intake.
- Client-supplied fingerprint remains a backend/test-path input when
  intake is eventually enabled; server-derived fingerprint is future
  work (audit V-3).
- Hosted behaviour is unverified until the owner pushes and the
  synthetic smoke runs; no hosted DB/Auth mutation was made by Muse
  for this package.

## Validation

`scripts/test-sharing-realid-gate-00910.mjs` (11 scenarios, in
`npm test` chain as `test:sharing-realid-gate-00910`): flag defaults
off and clients cannot read/flip it; sharing RPC refuses and creates
nothing; legacy share grants no search/detail/shortlist/profile
read while a pending invitation still gives card + recruitment tier;
identity upload/submit/review refuse while off, CV quarantine and
withdraw still work; flag flip needs a new reason and is audited;
with the flag on in the synthetic DB, identity upload/submit/verify
work and consent withdrawals block intake/verification until
re-granted; frontend hides identity kind and submit/review.
Existing full-schema tests that used sharing as a fixture were moved
to genuine invitation/application relationships or had vestigial
sharing calls removed; the identity lifecycle suite enables the flag
in its synthetic DB only.
