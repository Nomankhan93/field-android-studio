# Assistance integrity — migration 00920

Migration: `20261013000920_assistance_integrity.sql`
(head 00920, 121 migrations). Source: operations audit 2026-12-28
HIGH 1+2 (B-01/B-02) plus the delivery-confirmation slice of HIGH 6,
owner-approved 2026-12-28. Repo-only until the owner applies it hosted
(`supabase db push`); the frontend is already off the legacy path and
degrades gracefully before that. Real GPS/ID/money OFF, separation of
duties/budget stay with 2.46, consent wiring still needs the owner's
decision and is not in this package.

## What changes

- **Legacy `record_assistance` retired server-side.** New direct ledger
  entries are refused with a message directing staff to Beneficiary
  cases (case → assessed need → assistance request → approval →
  distribution plan → delivery), whatever the amount, date or category.
  An exact idempotent replay of an entry recorded before retirement
  returns that entry and creates nothing, so an uncertain
  pre-retirement save can still be reconciled; any variation is refused.
  Historical entries are preserved and remain voidable. The registry
  assistance panel no longer offers the direct-recording form.
- **One active approved request per assessed need.** Approving a second
  request while another approved request for the same need is still
  undelivered is refused unless the approver (NGO Admin/platform, as
  before) provides an explicit override reason (≥10 characters). The
  override is stored on the request (`need_override_reason/by/at`,
  shown in the case workspace) and written to `audit_events` with the
  conflicting approved request IDs. Approval locks the need row, so
  concurrent approvals cannot both pass. Once the first request is
  delivered or cancelled, the next approval needs no override.
  `review_assistance_request` gains an optional 5th argument
  (`p_need_override_reason`, default null), so pre-00920 clients keep
  working unchanged.
- **Duplicate window beyond exact match.** Duplicate evaluation now
  blocks, in addition to exact same-day and `next_eligible_on` overlap:
  same-beneficiary, same-category recorded support delivered within
  30 days (any amount, quantity or kind), and same-need recorded
  support within 30 days (any category). Intra-project `same_person`
  match decisions now count alongside merged canonical identities.
  Canonical rows for the beneficiary and same-person-linked records are
  locked during evaluation so concurrent deliveries serialize. The only
  way through a block remains the existing authorized override
  (reason ≥10 characters; NGO Admin for visible conflicts,
  platform-only when protected cross-project conflicts exist), recorded
  on the delivery with the evaluation snapshot.
- **Delivery confirmation shows the amount.** The delivery recorder
  always shows the approved amount/quantity being committed (copied
  from the approved request, not editable there), the duplicate preview
  returns it from the server as well, visible matches show their
  amounts, and recording requires an explicit confirmation dialog
  naming the amount, category, program, date, funding and evidence
  before the ledger write. Cancelling keeps the form and the delivery
  idempotency ID for retry.

## Graceful degradation before `db push`

The deployed frontend works against the pre-00920 hosted database: it
never calls `record_assistance`, the confirmation dialog is
client-side, and the review call only sends `p_need_override_reason`
when the approver typed one — in that case, before 00920 is pushed,
the UI reports that the second-request override is not active on the
server yet instead of silently dropping it. Until the owner pushes
00920, however, a direct API caller can still use the legacy RPC and
the old exact-match duplicate rules on the hosted server — the server
fix is the migration. Push promptly.

## Residual limits

- The 30-day window is a control, not an entitlement model: legitimate
  repeat support inside 30 days needs the audited override, and there
  is still no per-need monetary cap, stock or budget object (2.46).
- Unmerged canonical identities across organizations still do not
  conflict until merged; `same_person` decisions only exist
  intra-project. Cross-org duplicate protection remains
  canonical-merge-dependent.
- Separation of duties (creator ≠ approver ≠ deliverer ≠ overrider)
  and consent wiring for case/assistance/sharing are unchanged and
  remain owner/2.46 decisions.
- Hosted behaviour is unverified until the owner pushes; no hosted
  DB/Auth mutation was made by Muse for this package.

## Validation

`scripts/test-assistance-integrity-00920.mjs` (12 scenarios, in
`npm test` chain as `test:assistance-integrity-00920`): legacy refusal
across amount/date/category variation and for NGO Admin; exact replay
returns the historical entry, varied replay refused; first approval
stores no override; second active approval refused without/with short
override, succeeds with explicit override stored + audited with
conflicting request IDs; legitimate delivery with preview amount/window
and idempotent replay; amount/date-varied second delivery same
need+category refused without override and for project-manager
override, succeeds with NGO Admin override audited in the delivery
snapshot; same-category varied amount on a different need blocked;
different category/need inside the window delivers; intra-project
`same_person` history blocks; anonymous denied; frontend off the
legacy path and confirming amount before record. Existing full-schema
suites that seeded assistance through the legacy RPC
(correctness276, phase28, phase29) now seed pre-existing ledger history
directly as a root fixture.
