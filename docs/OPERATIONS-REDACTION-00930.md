# Operations redaction — migration 00930

Migration: `20261013000930_operations_redaction.sql`
(head 00930, 122 migrations). Source: operations audit 2026-12-28
HIGH B-03 (full-row direct SELECT) + MEDIUM B-06 (case GPS outside
the D10a model), owner-approved 2026-12-28. Repo-only until the
owner applies it hosted (`supabase db push`); the frontend degrades
gracefully before that. Real GPS/ID/money OFF. Consent/data_sharing
wiring still needs the owner's subject-mapping decision and is not
in this package; auditor intent is unchanged (metadata-only for
operations sensitive reads).

## What changes

- **Column-level SELECT revoked on sensitive columns** (00840/00900
  pattern) across beneficiary cases/needs/assistance
  entries/requests/plans, registry persons/households, match and
  revision tables, canonical registry, controlled-sharing tables and
  operational tasks/events: `identity_snapshot`/`need_snapshot`/
  `request_snapshot`/revision `snapshot`, `birth_date`, and sensitive
  free text (case summary, need/assistance description, request
  purpose, plan location/instructions/responsible party, reasons,
  review notes, funding/evidence references, sharing purpose/notes,
  task title/description/metadata). There is no beneficiary phone,
  address or ID column in this schema; exact GPS stays on follow-ups
  (already RPC-only deny-all). Safe list columns (ids, numbers,
  status, category, amounts, dates, versions, and list identity
  name/household label/case title) remain granted.
- **Direct-row RLS is exact-relationship only.** Project-manager
  staff of the row's project and NGO admins of its organization keep
  direct safe-column rows; collectors/area focals keep their
  survey-side person/household access. Platform standing roles
  (super_admin/admin/survey_manager) and the auditor get no direct
  beneficiary rows — their surfaces are the RPCs below. Delegated
  case owners use the audited delegated RPCs only.
- **Tier-redacted page/detail RPCs.** Existing definer RPCs (case
  queue/detail, plan queue, follow-up queue, assistance ledger,
  intake options, ownership detail, delegated queues/detail,
  registry match candidates, sharing context, task queue/detail, map
  page) keep their authorization and payload shape and now redact
  per row by tier, adding `access_tier`/`redacted`/
  `withheld_fields`: case owner, project manager (own project),
  org admin (own org) and platform break-glass (active 00830
  session for the project, reason + expiry) receive exact identity
  and free text; platform standing access receives operational
  metadata only (no name, DOB, identity snapshot, sensitive free
  text or exact GPS); the auditor receives metadata only (counts,
  status, dates). New RPCs replace the remaining direct UI reads:
  `operations_person_detail`, `operations_household_options`,
  `operations_registry_page`, `operations_match_history`,
  `operations_assistance_page`, `operations_assistance_recent`,
  `operations_needs_page`, `operations_need_detail`,
  `operations_need_history`, `operations_sharing_detail`.
- **Exact reads are audit-logged.** Every exact identity/GPS page or
  detail read writes an `audit_events` row
  (`operations_sensitive_read`) with surface, tier, project/case/
  person, exact row counts and, for break-glass, the session reason.
- **Case follow-up GPS behind D10a (B-06).** Delegated detail/queue
  exact coordinates now require the recorder, a D10a holder for the
  project (project manager, org capability grant, platform
  break-glass) or an area focal inside the case geography; other
  delegates see `gps_redacted` with coordinates/note withheld.
  Beneficiary `survey_participation` withdrawal redacts case GPS
  for everyone, including the recorder and the map follow-up layer
  (which now carries the person link instead of `person_id=null`).
- **UI off `select("*")`/direct sensitive reads** for in-scope
  surfaces (assistance panel, needs panel/detail, registry record,
  sharing workspace, survey registry list, dashboards, cases/
  delegated/ledger/task rendering), with honest withheld-field
  labels and tier-redaction notices.

## Graceful degradation before `db push`

The deployed frontend works against the pre-00930 hosted database:
new RPCs are probed and, when missing (PGRST202/42883), surfaces
fall back to explicit-column direct reads with a clear
"operations redaction not active on the server yet" notice — never
a crash and never `select("*")`. Wrapped RPCs keep their signatures,
so queues/details render unchanged pre-push (without the new
redaction fields, which the UI treats as unredacted legacy payload).
Until the owner pushes 00930, however, the hosted server still
allows the old full-row direct SELECT and ungated delegated GPS —
the server fix is the migration. Push promptly.

## Residual limits

- Canonical-registry merge review and controlled-sharing summaries
  keep their existing governed, read-audited exact-identity RPCs
  (platform merge decisions and dual-approved sharing need them);
  only their direct-table columns were revoked. Platform standing
  identity access therefore remains inside those two audited
  workflows, not in operations queues/details.
- `audit_events` visibility (auditor/ngo_manager global read,
  B-07/C-4/C-5), retention classes for identity/snapshots (B-11),
  separation of duties and budget/stock (2.46), and consent wiring
  for case/assistance/sharing (B-05/C-1) are unchanged and remain
  owner/2.46 decisions.
- Exact-tier queue pages audit-log once per page with a row count,
  not once per beneficiary; detail reads log per case/person.
- Hosted behaviour is unverified until the owner pushes; no hosted
  DB/Auth mutation was made by Muse for this package.

## Validation

`scripts/test-operations-redaction-00930.mjs` (12 scenarios, in
`npm test` chain as `test:operations-redaction-00930`): direct
sensitive-column SELECT denied for project manager, org admin,
platform, auditor and delegate (and anon denied entirely); safe
list columns remain for exact relationships while platform/auditor
direct rows are withheld and another project's manager sees none;
project manager and org admin exact detail with audit row per read;
other-project manager refused detail/queue/person/need; platform
cross-org queue/detail/intake/person carry no name, DOB, identity
snapshot or free text; break-glass unlocks exact identity with the
reason audited and expiry re-redacts; auditor metadata-only queues,
detail, ledger and task titles; assigned case owner exact identity
and recorder GPS audit-logged; delegate who did not record GPS is
redacted in detail and queue while the project manager's map layer
is exact and platform standing map GPS is withheld;
survey-consent withdrawal redacts case GPS for recorder, delegate
and PM map; needs/registry pages tier-redact; frontend off
`select("*")` for in-scope surfaces with redaction notices wired.
