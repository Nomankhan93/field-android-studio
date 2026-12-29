# Step 3 — server-authority enforcement (00950)

Owner-directed 2026-12-29. Principle: screen hiding is not security;
every screen's RPC/RLS must give only role-entitled data. Baseline:
remote main `beda65a` (Step 1 PR #47, Step 2 PR #48), migration head
00940/123. Migration `20261013000950_server_authority_step3.sql` is
repo-only until the owner runs `supabase db push`; the frontend
degrades gracefully before that. No capability widened. The auditor
`audit_events` global-read scope is an open owner decision and was
not changed. Real GPS/ID/money remain OFF.

## Inventory result

Every dashboard/screen data path was inventoried against final-schema
grants, RLS policies and RPC guards (PGlite applying all migrations):

- **FieldWorker (personal)** — applications/assignments/invitations/
  certificates/notifications own-row RLS; `attendance_workspace`
  own-scope with D10a GPS tiering; `my_withdrawal_summary` own;
  `work_experience_history` profile-tier gated. No gap.
- **Organization Head** — projects/applications/assignments/cases/
  payables own-org via `can_manage_project` /
  `operations_project_exact` / `can_read_payables`;
  `organization_team` and finance `operational_report` org-admin
  gated. No gap.
- **Focal person / project manager** — finance is server-gated, not
  just hidden: `operational_report` finance/payables kinds,
  `project_funding_assurance` and all finance/payable tables refuse
  focal/PM (`can_read_finance` = platform finance or own-org admin).
  Focal response counts are area-scoped
  (`can_review_project_area`); delegated cases are tier-redacted.
  No finance gap. (Assignment/project compensation *terms* — rate,
  caps — remain visible to the project team and the worker as
  recruitment terms; they are not funding/ledger data. Flagged as a
  residual owner decision below.)
- **Specialist staff** — queues scoped: `partner_ngo_applications`
  organization-review only, `volunteer_profiles` safe columns +
  profile tier, survey responses safe columns (answers RPC-only,
  00840), operations metadata tiers (00930),
  `operational_report` allowed-kinds per role. Two cross-queue
  direct reads remained (G1, G2 below).
- **Auditor** — metadata-only operations/reporting; no direct
  project/profile/application rows. `audit_events` global read
  unchanged (owner decision pending).
- **Platform Survey Ops (`survey_manager`)** — cross-org project/
  response/case-metadata scope as designed; finance refused;
  beneficiary exact data break-glass only (00930).

## Gaps fixed in 00950

- **G1 accounts directory** — organization-review and
  Field-Worker-review specialists could read every account row
  (email, name, platform role). Direct read is now self or platform
  admin; specialist workflows already use guarded RPCs.
- **G2 organization phone/address** — readable by every active
  account although no directory screen displays them. Now RPC-only
  via `organization_contact_detail` (own-org admin or organization
  review); directory fields (name, registration, contact person,
  email) stay directory-visible as the Partner NGOs screen shows
  them. Frontend selects explicit safe columns and merges the RPC
  detail on entitled screens, with a pre-migration fallback.
- **G3 exact attendance GPS columns** — latitude/longitude/accuracy/
  note on `assignment_session_locations` were directly SELECTable
  by exact-GPS holders, bypassing D10a tiering and read-audit
  logging. Exact columns are RPC-only
  (`attendance_workspace`/`attendance_session_detail`/map, tiered +
  logged); safe metadata stays under the D10a row policy.
- **G4 areas/programs visibility** — policies only checked the
  organization row exists, so suspended accounts and peers could
  read inactive organizations' operating areas/programs. Now active
  account plus active organization, active membership, or
  organization review.

## Validation

`scripts/test-server-authority-step3.mjs` (registered in
`npm test`): negative tests per role — cross-org, peer,
focal/PM finance, auditor exact-data, specialist other-queue,
fieldworker other-user, org head other-org — with the legitimate
path asserted beside each refusal.

## Residuals / owner decisions

- Auditor `audit_events` global read: unchanged, still open.
- Compensation terms visibility to focal/PM/survey-ops (rate/caps on
  assignments, projects, opportunities, attendance rows): treated as
  recruitment terms, not finance. Restricting them would need
  column revokes on three tables plus entitled-term RPCs; owner to
  decide if that is wanted.
- Application profile snapshots (incl. phone) remain readable by
  project managers and Platform Survey Ops who review recruitment;
  consented at application time.
- Authenticated end-to-end behaviour and hosted migration history
  remain unverified from Muse's side (no direct Supabase access);
  CI green not claimed (check-runs 403).
