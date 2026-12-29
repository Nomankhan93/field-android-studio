# Current validation — FieldLance 2.45.0

[Phase](PHASE-2.45.0.md) · [Upgrade](UPGRADE-2.45.0.md) · [Validation](VALIDATION-2.45.0.md) · [Exit checklist](RELEASE-2.45.0-EXIT.md)

Migration head 00950 (124 migrations). Server-authority Step 3 (00950): accounts directory is self/platform-admin only (specialist cross-queue email/name/role read closed); organization phone/address are RPC-only (organization_contact_detail, own-org admin or organization review) with explicit safe-column directory selects and a pre-migration frontend fallback; exact attendance GPS columns are RPC-only under the D10a tiered, read-audited surfaces; operating areas/programs follow organization visibility and active-account status. Focal/PM finance, auditor metadata-only operations and specialist queue scoping were verified already server-gated and are pinned by negative tests (docs/SERVER-AUTHORITY-STEP3.md). Consent ordering (00940): a survey form captured/queued before a consent withdrawal no longer re-grants consent on sync — the client stamps consent_captured_at at submit, only a capture strictly after the withdrawal is a fresh re-consent, and stale/missing/legacy stamps save redacted with the withdrawal standing (approval blocked, audited, surfaced as needs_attention); withdraw and save serialize on a per-person advisory lock. Operations redaction (00930): sensitive beneficiary columns (identity snapshots, birth date, sensitive free text, revision snapshots, sharing purpose/notes, task title/metadata) are RPC-only via column-scoped SELECT grants; direct rows are exact-relationship only (project manager own project, org admin own org, collector/area-focal survey access), while platform standing roles get operational metadata only and the auditor metadata only through tier-redacted page/detail RPCs, with break-glass (00830) unlocking exact identity and every exact identity/GPS read audit-logged; case follow-up GPS is behind the D10a gate and survey-consent withdrawal redacts it incl. the map layer. Assistance integrity (00920): legacy record_assistance retired server-side (exact replay of pre-retirement entries only; new support only through case/need/request/approval/plan/delivery), one active approved request per assessed need with explicit stored+audited override, 30-day same-category/same-need duplicate window beyond exact match incl. intra-project same_person decisions, delivery recorder shows and confirms the approved amount before recording. Sharing retirement + real-ID server gate (00910): permanent profile sharing is retired server-side (set_profile_sharing refuses; legacy profile_shares rows are inert, not deleted) and real-ID intake is server-enforced OFF (app_private flag real_id_intake=false; identity upload/submit/review refuse; owner-only flip with recorded reason + audit; identity/document consent withdrawal blocks intake). Profile privacy (00900): directory search returns a minimal card (name/skills/languages/availability/area/status/verification badge, never phone, home address or reference contacts); the full profile is the audited get_volunteer_profile RPC with relationship-tier redaction (offered/pending invitation stays recruitment-redacted; accepted assignment, active membership or staff review unlocks contact fields); direct SELECT on volunteer_profiles detail columns is revoked (column-scoped grant). Pre-gate hardening (00890): residual authenticated grants revoked (DELETE on 7 tables, UPDATE on the 5 where it was never explicitly granted; admin-review/legal-hold-release UPDATE kept) so append-only holds at the grant layer; RLS codified on app_private.wallet_capabilities + project_closure_finalization_guards (deny-all, no policies; hosted already had RLS per the 2026-12-28 advisor export that closed F3); 73 hot FK indexes (scope/operational FKs only, attribution FKs left unindexed, no unused-index drops); pgcrypto pinned in the extensions schema when available. Migration 00950 is repo-only until the owner applies it hosted (supabase db push); hosted history rows/authenticated E2E still unverified. 365-day GPS retention was confirmed by owner 2026-12-27; no retention scheduling. 2.45 exit gate remains open: Section B Auth evidence, F3 confirmation and synthetic smoke pending; PKCE and server AAL2 deferred. Real-ID intake, real GPS and real money stay OFF.

## Previous release H-r1

Current release controls are in [H-r1](RELEASE-2.43.1-H-r1.md).

Current phase: [2.43.1-H — Upgrade Rehearsal, Certification & Coordinated Activation](PHASE-2.43.1-H.md). Validation contract is in [VALIDATION-2.43.1-H-r1.md](VALIDATION-2.43.1-H-r1.md). Migration head remains 00700.

H combines the strict 14-scenario financial matrix with full preflight, real PostgreSQL authorization and D/E/F/G concurrency, transactional interruption/recovery, sanitized populated-clone rehearsal, old/new client compatibility, hosted dry-run, backup/recovery evidence and controlled production smoke. See `VALIDATION-RESULTS-2.43.1-H.md` for what was actually executed in the build environment.

# Historical validation — FieldLance 2.43.1-G

See [VALIDATION-2.43.1-G.md](VALIDATION-2.43.1-G.md) for operational integration and sweep validation.

# Historical validation — FieldLance 2.43.1-E

See [VALIDATION-2.43.1-E.md](VALIDATION-2.43.1-E.md) for payable realization, settlement and late-evidence validation.

# Historical validation — FieldLance 2.43.1-C

See [VALIDATION-2.43.1-C.md](VALIDATION-2.43.1-C.md) for finite-cap/publication-envelope and every-paid-offer reservation validation.

# Historical validation — FieldLance 2.43.1-B

See [VALIDATION-2.43.1-B.md](VALIDATION-2.43.1-B.md) for the reservation-foundation schema/security/concurrency validation.

# Historical validation — FieldLance 2.43.1-A

See [VALIDATION-2.43.1-A.md](VALIDATION-2.43.1-A.md) for the financial-contract specification/characterization gate, targeted funding/payables/closure regressions and the distinction between normal Phase-A characterization and future strict 2.43.1 enforcement. No migration or hosted database deployment is included.

# Historical validation — FieldLance 2.43.0

See [VALIDATION-2.43.0.md](VALIDATION-2.43.0.md) for the dedicated data-integrity regression, Task Center/analytics/cases/project-lifecycle/attendance-finance regressions, build gates and database-release certification guidance.

# Historical validation — FieldLance 2.42.11

See [VALIDATION-2.42.11.md](VALIDATION-2.42.11.md) for the dedicated dashboard/table/form/dialog consistency contract, targeted workspace/analytics/identity/accessibility/mobile regressions, TypeScript/build gates and final preflight guidance.

# Historical validation — FieldLance 2.42.10

See [VALIDATION-2.42.10.md](VALIDATION-2.42.10.md) for the dedicated Offline / Mobile Field contract, device/sync/mobile regressions, TypeScript/build gates and final preflight guidance.

# Historical validation — FieldLance 2.42.9

See [VALIDATION-2.42.9.md](VALIDATION-2.42.9.md) for the dedicated Beneficiary Cases regression, historical case/distribution/assistance/follow-up/ownership checks, Project Workspace/UI/accessibility checks, TypeScript/build gates and final preflight guidance.
