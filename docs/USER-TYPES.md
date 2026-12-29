# User types — canonical taxonomy

Status: owner-approved product taxonomy, recorded 2026-12-29 against remote
main `455e9f1` (PR #45), migration head 00940 / 123 migrations. This document
names the four product groups and maps each one onto the existing database
model. **It changes no architecture**: there is still one account type, no
new `account_type` column, no migration, and no role is deleted. Specialist
platform roles stay as they are; any capability-grant layer is a future
(2.46 SoD) decision, not part of this package. Real-ID intake, real GPS and
real money remain OFF.

## The four product groups

1. **FieldWorker** — the individual who does field work (surveys, outreach,
   assessments, monitoring, data collection).
2. **Organization Head (CEO / President)** — the person who leads a partner
   organization on FieldLance. In the database this is the organization's
   `ngo_admin` member; the organization itself is an entity, not a user, and
   never logs in.
3. **Organization Focal Persons** — people an organization puts in charge of
   delivery: **Area Manager**, **Team Leader**, **Project Survey Lead**. These
   are product titles; in the database they map to the project-scoped
   assignments `project_manager` (whole project) and `area_focal_person`
   (assigned geography only). See the naming warning below — never map an
   organization focal title onto a platform staff role.
4. **FieldLance Staff** — FieldLance's own team (not field workers, not
   organization people): **Admin** and **Super Admin**, plus the specialist
   sub-roles `volunteer_manager` (Field Worker review), `ngo_manager`
   (organization review), `survey_manager` (Platform Survey Ops) and
   `auditor`. Specialist roles are retained for least-privilege; a small team
   may simply use only Admin/Super Admin.

A **beneficiary is a record, not a user**: beneficiaries live in the canonical
registry / cases / assistance records (`canonical_persons` and related
tables), have no login, no account and no workspace.

## How the groups map to the database

There is exactly one login type: a Supabase auth user plus an `accounts` row
(`supabase/migrations/20260911000100_poem_foundation.sql`). Everything else is
a role, membership or assignment attached to that one account, so **one
account can wear several hats at once** — e.g. FieldWorker in the personal
workspace, `ngo_admin` of one organization, and Area Focal Person on one of
its projects. Only `platform_role` is singular: an account holds exactly one
platform role at a time.

| Product group / title | Database representation | Workspace |
|---|---|---|
| FieldWorker | `accounts.platform_role = 'volunteer'` **plus** worker enrollment and a worker profile (see gate below) | `personal` |
| Organization Head (CEO / President) | `organization_memberships` row, role `ngo_admin`, status active, for that organization | `organization` |
| Organization member (focal prerequisite, see below) | `organization_memberships` row, role `member`, status active | none by itself |
| Project Survey Lead / Team Leader | `project_staff_assignments` role `project_manager` on that project | `project` |
| Area Manager | `project_staff_assignments` role `area_focal_person`, scoped to 1–25 assigned geographies inside the project and organization areas | `project` |
| FieldLance Admin | `platform_role = 'admin'` | `staff` |
| FieldLance Super Admin | `platform_role = 'super_admin'` | `staff` |
| FieldLance Staff — Field Worker Review | `platform_role = 'volunteer_manager'` | `staff` |
| FieldLance Staff — Organization Review | `platform_role = 'ngo_manager'` | `staff` |
| Platform Survey Ops | `platform_role = 'survey_manager'` | `staff` |
| FieldLance Auditor | `platform_role = 'auditor'` | `staff` |
| Beneficiary | registry/case/assistance record only; no `accounts` row, no auth user | none |

The seven `platform_role` values are `volunteer` (default), `admin`,
`super_admin`, `volunteer_manager`, `ngo_manager`, `auditor` and
`survey_manager`. Workspaces (`personal`, `organization`, `staff`,
`project`, `onboarding`, `access`) are scopes of the one account, not
account types (`src/app/capabilityContract.ts`). UI capability/navigation
rules only shape what is shown; PostgreSQL RLS and guarded RPCs are the
authority.

## Rules that are easy to get wrong

### `volunteer` is not automatically a FieldWorker

Every new signup starts as `platform_role = 'volunteer'`, including
organization-intent signups. An organization-intent account has
`worker_enrollment = 'none'` and no worker profile row, and does **not** get
the personal FieldWorker workspace. The personal workspace requires worker
enrollment (or a legacy enrolled profile) **and** a profile row — the gate
is enforced server-side in the signup trigger / `my_workspace_access`
(`supabase/migrations/20261009000900_identity_workspace_stabilization.sql`). So: `volunteer` is the default
platform role; **FieldWorker = `volunteer` + enrollment + profile**.

### Focal persons need organization membership first

`project_manager` and `area_focal_person` assignments are project-scoped,
time-bounded, and require an **active organization membership**
(`ngo_admin` or `member`) in the project's organization — checked both when
the assignment is made (`assign_project_staff`) and at runtime
(`project_staff_active`). The plain `member` role is therefore not
powerless: it is the prerequisite that makes focal authority possible.
**Suspending the membership immediately revokes the person's project
authority**, even if the project assignment row still exists. Area focal
geographies must lie inside both the project areas and the organization
operating areas.

### How each group gets in

- **Two-door signup.** Self-service signup has exactly two doors:
  **Field Worker** and **Organization** (`src/features/auth/Auth.tsx`,
  `onboarding_intent` `worker` / `organization`). There is no self-service
  door for focal persons or FieldLance Staff.
- **Focal persons are invited/assigned by their organization** (through the
  project team flow, after membership exists). They never self-register as
  focal persons.
- **FieldLance Staff are promoted by a Super Admin only**
  (`set_account_access` is super-admin-only server-side). Nobody can grant
  themselves or anyone else a staff role below that bar.

### ⚠️ Naming warning: `survey_manager` is NOT an organization title

`survey_manager` ("Platform Survey Ops" in the UI) is a **FieldLance Staff**
role with cross-organization survey authority and eligibility for break-glass
exact-GPS access (reason + project scope required; it is not standing exact
access). **Never assign `survey_manager` to an NGO/organization focal
person** because their job title mentions surveys — that would hand an
organization person platform-wide, cross-organization power. Organization
survey leads map to `project_manager`; area leads map to
`area_focal_person`. The UI label is deliberately "Platform Survey Ops", not
"Survey Manager", to keep the collision visible (see
`publicRoleLabels` in `src/shared/ui/FormFields.tsx`).

### Auditor: what is decided, what is still open

Decided and enforced:

- The auditor is FieldLance Staff (`platform_role = 'auditor'`) with the
  staff workspace but without field-worker-review, organization-review,
  survey-management or finance capabilities.
- Operations data is **metadata-only** for the auditor (00930 tier-redacted
  RPCs; exact identity/GPS only through the audited break-glass path). This
  part is settled — see `docs/OPERATIONS-REDACTION-00930.md`.

Still open owner decision:

1. **Global `audit_events` read** — the auditor can currently read audit
   events globally via `can_audit()`; whether that breadth stays is an owner
   decision.

Resolved 2026-12-29 (Step 1 role-based screens, owner-approved): staff
navigation is strictly capability-matched. Partner NGOs requires
organization review, Survey projects requires survey management, and
Verification requires a verification-manager capability, so the auditor's
staff nav is Reports, Overview, Task Center, Notifications and Activity
(all server-scoped per role). Staff without a project relationship
(auditor, Field Worker review, Organization review) cannot deep-link into
a project workspace; project tabs follow the caller's relationship
(`getAuthorizedProjectTabs` in `src/app/capabilityContract.ts`), and
in-screen actions a role cannot use are hidden. No capability was widened
and no migration was added; RLS/RPC authority is unchanged.

## Step 2 role dashboards (2026-12-29, owner-approved)

Each workspace home is now a role dashboard; switching workspace changes the
dashboard. Section visibility is derived in
`src/features/dashboards/roleDashboardModel.ts` (presentation only; RLS/RPC
authority unchanged, no migration, no capability widened):

- **FieldWorker (personal)** — assignments/offers, pending invitations,
  attendance today + last 30 days, payables/wallet summary (mock-verified
  wallets stated as quarantined; recorded entitlements are not a live
  balance), profile completeness, offline sync/device queue, certificates.
- **Organization Head (organization)** — projects, team & focal persons,
  approvals pending (applications, survey review, invitations, identity
  changes), finance summary (payable/journal accounting, not wallet
  balances), operating areas, compliance document status.
- **Focal persons (project)** — project tasks, survey progress, delegated
  cases in their area (server redaction tiers), team roster breakdown.
  **No finance section for `area_focal_person` or `project_manager`**, even
  if a finance flag is passed; project finance remains organization-admin /
  platform-finance only.
- **FieldLance Staff (staff)** — one review queue per capability held
  (Field Worker / organization / survey / finance); a specialist sees only
  their own queue. Platform health and a metadata-only recent-audit card
  (action + time, never event detail) are admin / super-admin / auditor
  only; the auditor gets no review queue.

Metrics are exact counts (`count: 'exact'` head queries) or existing server
aggregates (`operational_report`, `attendance_workspace`,
`my_delegated_case_queue`, `my_withdrawal_summary`), each labelled with its
scope; capped previews are labelled as such. Coverage is pinned by
`scripts/test-role-dashboards-step2.mjs`.

## UI labels

Every known role has a human label in `publicRoleLabels`
(`src/shared/ui/FormFields.tsx`); the UI must never show a raw snake_case
role name. Current labels: Field Worker, Organization Admin, Organization
Member, Project Manager, Area Focal Person, Project Staff, Platform Survey
Ops, FieldLance Auditor, FieldLance Admin, FieldLance Super Admin,
FieldLance Staff — Field Worker Review, FieldLance Staff — Organization
Review. Coverage is pinned by `scripts/test-user-types-labels.mjs`.
