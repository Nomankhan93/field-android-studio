# Current architecture note — FieldLance 2.45.0

[Phase](PHASE-2.45.0.md) · [Upgrade](UPGRADE-2.45.0.md) · [Validation](VALIDATION-2.45.0.md) · [Exit checklist](RELEASE-2.45.0-EXIT.md)

Migration head 00950 (124 migrations). Server-authority Step 3 (00950): accounts directory is self/platform-admin only (specialist cross-queue email/name/role read closed); organization phone/address are RPC-only (organization_contact_detail, own-org admin or organization review) with explicit safe-column directory selects and a pre-migration frontend fallback; exact attendance GPS columns are RPC-only under the D10a tiered, read-audited surfaces; operating areas/programs follow organization visibility and active-account status. Focal/PM finance, auditor metadata-only operations and specialist queue scoping were verified already server-gated and are pinned by negative tests (docs/SERVER-AUTHORITY-STEP3.md). Consent ordering (00940): a survey form captured/queued before a consent withdrawal no longer re-grants consent on sync — the client stamps consent_captured_at at submit, only a capture strictly after the withdrawal is a fresh re-consent, and stale/missing/legacy stamps save redacted with the withdrawal standing (approval blocked, audited, surfaced as needs_attention); withdraw and save serialize on a per-person advisory lock. Operations redaction (00930): sensitive beneficiary columns (identity snapshots, birth date, sensitive free text, revision snapshots, sharing purpose/notes, task title/metadata) are RPC-only via column-scoped SELECT grants; direct rows are exact-relationship only (project manager own project, org admin own org, collector/area-focal survey access), while platform standing roles get operational metadata only and the auditor metadata only through tier-redacted page/detail RPCs, with break-glass (00830) unlocking exact identity and every exact identity/GPS read audit-logged; case follow-up GPS is behind the D10a gate and survey-consent withdrawal redacts it incl. the map layer. Assistance integrity (00920): legacy record_assistance retired server-side (exact replay of pre-retirement entries only; new support only through case/need/request/approval/plan/delivery), one active approved request per assessed need with explicit stored+audited override, 30-day same-category/same-need duplicate window beyond exact match incl. intra-project same_person decisions, delivery recorder shows and confirms the approved amount before recording. Sharing retirement + real-ID server gate (00910): permanent profile sharing is retired server-side (set_profile_sharing refuses; legacy profile_shares rows are inert, not deleted) and real-ID intake is server-enforced OFF (app_private flag real_id_intake=false; identity upload/submit/review refuse; owner-only flip with recorded reason + audit; identity/document consent withdrawal blocks intake). Profile privacy (00900): directory search returns a minimal card (name/skills/languages/availability/area/status/verification badge, never phone, home address or reference contacts); the full profile is the audited get_volunteer_profile RPC with relationship-tier redaction (offered/pending invitation stays recruitment-redacted; accepted assignment, active membership or staff review unlocks contact fields); direct SELECT on volunteer_profiles detail columns is revoked (column-scoped grant). Pre-gate hardening (00890): residual authenticated grants revoked (DELETE on 7 tables, UPDATE on the 5 where it was never explicitly granted; admin-review/legal-hold-release UPDATE kept) so append-only holds at the grant layer; RLS codified on app_private.wallet_capabilities + project_closure_finalization_guards (deny-all, no policies; hosted already had RLS per the 2026-12-28 advisor export that closed F3); 73 hot FK indexes (scope/operational FKs only, attribution FKs left unindexed, no unused-index drops); pgcrypto pinned in the extensions schema when available. Migration 00950 is repo-only until the owner applies it hosted (supabase db push); hosted history rows/authenticated E2E still unverified. 365-day GPS retention was confirmed by owner 2026-12-27; no retention scheduling. 2.45 exit gate remains open: Section B Auth evidence, F3 confirmation and synthetic smoke pending; PKCE and server AAL2 deferred. Real-ID intake, real GPS and real money stay OFF.

## Previous release H-r1

Current release controls are in [H-r1](RELEASE-2.43.1-H-r1.md).

Current phase: [2.43.1-H — Upgrade Rehearsal, Certification & Coordinated Activation](PHASE-2.43.1-H.md). Validation: `docs/VALIDATION-2.43.1-H.md`. Migration head remains 00700; H adds certification/activation tooling only.

H does not change the A–G runtime architecture. It certifies the existing reservation/ledger/closure/sweep model across populated-upgrade, authorization, multi-session concurrency, compatibility and production activation boundaries. Hosted mutation is fail-closed behind local PASS evidence, reviewed dry-run and backup manifest.

# Historical architecture note — FieldLance 2.43.1-G

G keeps the B/D/E/F ledger and lock architecture authoritative and finishes the operational layer. Expired protection is selected only after full eligibility filtering, then processed in deterministic order with `FOR UPDATE ... SKIP LOCKED` under the existing project-global closure lock and per-currency locks. Authoritative recruitment-envelope release records an append-only reservation event back to free reserve; legacy commitments use their existing terminal record. The UI consumes server-derived funding, release, blocker and closure state rather than inventing a parallel financial model.

# Historical architecture note — FieldLance 2.43.1-E

E introduced authoritative contract realization/settlement state while retaining the immutable finance journal as monetary authority. See `docs/PHASE-2.43.1-E.md`.

# Historical architecture note — FieldLance 2.43.1-C
2.43.1-C activates the first two liability-protection owners beside the existing monetary ledger. A paid opportunity has an explicit finite cap and a funded recruitment envelope; issuing a paid formal offer atomically transfers envelope allocation into an authoritative per-contract reservation (or acquires direct-shortlist/historical protection from proven free reserve). Worker acceptance verifies that same hold and never reserves twice. Existing finance journals remain monetary authority; amendment holds, payable realization and all-currency closure remain later phases.

The B project/currency serialization boundary remains canonical. Trigger-driven marketplace synchronization uses a non-blocking same-scope advisory acquisition so an already-held project row cannot deadlock against a concurrent canonical finance mutation; it fails with a safe retry instead. See `docs/PHASE-2.43.1-C.md` and `docs/RESERVATION-CONCURRENCY-PROTOCOL-2.43.1-B.md`.

# Historical architecture note — FieldLance 2.43.1-B

2.43.1-B added the shadow-only reservation/security/concurrency foundation: recruitment envelopes, per-contract reservations, amendment holds, append-only events, payload-bound mutation identity, conservative legacy classification and canonical financial locks.

# Historical architecture note — FieldLance 2.43.1-A

2.43.1-A adds no runtime architecture. It freezes the target 2.43.1 financial-contract model before implementation: the existing immutable finance ledger remains monetary authority, while future recruitment envelopes, contract reservations and amendment holds will form a liability-protection layer rather than a second payment ledger. Concurrency protection begins with the reservation foundation in Phase B, and C1/C2/D/E/F are development boundaries rather than automatically safe production-activation boundaries.

No database migration, table shape, RLS, grant, RPC behavior, route, capability, recruitment, payable or project-closure runtime change is included.

# Historical architecture note — FieldLance 2.43.0
2.43.0 aligns three derived/read-model surfaces with their already-authoritative workflow records. Operational tasks continue to be derived from survey-response state, but `correction_required` now matches the actual response vocabulary. Operational case reporting derives due dates from scheduled `beneficiary_case_followups` before using the older case-level fallback. Work history continues to aggregate assignment/response evidence, but direct-assignment completion now follows staged `project_closure_state` rather than treating collection closure as full operational completion.

No table shape, RLS, grant, route, capability, attendance/payable engine or finance-calculation architecture changes are included.

# Historical architecture note — FieldLance 2.42.11

2.42.11 extends the feature-local 2.42 presentation architecture to the three role dashboards and the remaining audited operational record surfaces. Dashboard CSS is scoped per feature, shared `MetricCard`/`StatusBadge`/`Alert` primitives own repeated presentation, and Reports/Geography/Organization review/Volunteer Directory/Memberships use shared desktop `DataTable` plus mobile `MobileRecordCard` patterns. Only forms adjacent to those surfaces are migrated.

`ActionDialog` keeps its behavioral API and focus contract while its presentation moves to the current token/target-size contract. Organization-review and membership confirmations capture the selected entity/action payload before confirmation. Existing data sources, pagination, RPC argument shapes, routes, capability rules and backend authorization remain authoritative.

# Historical architecture note — FieldLance 2.42.10

2.42.10 extends the feature-local 2.42 presentation architecture to Offline / Mobile Field. `OfflineFieldWorkspace.module.css` and `SurveySyncStatus.module.css` own field-workspace layout while shared 2.42 primitives own tabs, metrics, tables/mobile records, statuses, alerts, buttons and dialogs. SurveyForm and AttendanceWorkspace remain separate existing feature workspaces and are embedded without redesign.

Encrypted survey/attendance stores, owner/generation guards, attachment resume state, stable request IDs, recovery-copy rules, service-worker shell and backend authorization remain unchanged. Device erase still clears local copies only and explicitly leaves server records unchanged; case operations, finance and basemaps remain unavailable offline.

# Historical architecture note — FieldLance 2.42.9

2.42.9 extends the feature-local 2.42 presentation architecture to Beneficiary Cases. `BeneficiaryCasesWorkspace.module.css` and `DelegatedCasesWorkspace.module.css` own case-surface layout/responsive presentation while shared 2.42 primitives own metrics, tabs, tables, mobile records, statuses, alerts, filters and buttons. Existing case-detail workflows continue to call the same guarded RPCs.

Client correctness changes are limited to create-intent identity: one exact case/request/plan/follow-up payload keeps one caller-generated UUID until success, matching the idempotent replay behavior already implemented by the backend. Delivered-assistance retry identity, duplicate-support controls, follow-up location evidence, ownership, closure eligibility, RLS and RPC authorization remain unchanged. No schema or migration change is included.

# Historical architecture note — FieldLance 2.42.8

2.42.8 extends the feature-local 2.42 presentation architecture to Workforce Payables and Project Finance. `PayablesWorkspace.module.css` and `ProjectFundingWorkspace.module.css` own target-surface layout/responsive presentation while shared 2.42 primitives/tokens own controls, cards, metrics, tables, mobile records, statuses, alerts and confirmations.

Payables remain an assignment-first subledger: paid assignment selection precedes `work_payable_statement`, payable-unit accounting and the immutable event journal. Project Finance remains an aggregate immutable-ledger view using existing funding status/assurance/reconciliation/closure/history contracts. No organization-wide payable aggregation or funding approval queue is introduced.

Client correctness additions are limited to context-safe Project Funding loading, captured financial confirmation payloads and successful-only funding-source form reset. PostgreSQL RPCs/RLS remain authoritative. `fundingRequest.ts` keeps the existing stable request identity and uncertain-retry semantics unchanged. No schema or migration change is included.
