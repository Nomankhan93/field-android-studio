// User-types taxonomy package (owner-approved 2026-12-29): canonical
// docs/USER-TYPES.md, complete role labels (no raw snake_case fallback for
// known roles), and truthful hosted-state wording in docs/PERMISSIONS.md.
// Docs/labels only; no migration, no capability or navigation change —
// auditor access/nav and specialist roles are deliberately unchanged.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = (p) => readFileSync(p, 'utf8');
let passed = 0;
const ok = (name, fn) => { fn(); passed += 1; console.log(`PASS ${name}`); };

const EXPECTED_LABELS = {
  volunteer: 'Field Worker',
  volunteer_manager: 'FieldLance Staff — Field Worker Review',
  ngo: 'Organization',
  ngo_admin: 'Organization Admin',
  member: 'Organization Member',
  ngo_manager: 'FieldLance Staff — Organization Review',
  survey_manager: 'Platform Survey Ops',
  auditor: 'FieldLance Auditor',
  admin: 'FieldLance Admin',
  super_admin: 'FieldLance Super Admin',
  project_manager: 'Project Manager',
  area_focal_person: 'Area Focal Person',
  project_staff: 'Project Staff',
};

ok('publicRoleLabels covers every known role with its canonical label', () => {
  const src = read('src/shared/ui/FormFields.tsx');
  const block = src.match(/publicRoleLabels[^=]*=\s*\{([\s\S]*?)\};/);
  assert.ok(block, 'publicRoleLabels map present');
  const entries = Object.fromEntries(
    [...block[1].matchAll(/(\w+):\s*'([^']+)'/g)].map((m) => [m[1], m[2]]),
  );
  for (const [role, label] of Object.entries(EXPECTED_LABELS)) {
    assert.equal(entries[role], label, `${role} label`);
    assert.doesNotMatch(label, /_/, `${role} label must not be snake_case`);
  }
  // survey_manager must never read as an organization survey title.
  assert.doesNotMatch(entries.survey_manager, /survey manager/i);
});

ok('every platform role offered in AccountAccess has a label', () => {
  const access = read('src/features/auth/AccountAccess.tsx');
  const values = access.match(/values=\{\[([\s\S]*?)\]\}/)[1];
  const roles = [...values.matchAll(/"(\w+)"/g)].map((m) => m[1]);
  assert.ok(roles.length >= 7, 'platform role options present');
  for (const role of roles) assert.ok(role in EXPECTED_LABELS, `${role} labelled`);
  // Confirm dialog shows labels, not raw role values.
  assert.match(access, /human\(account\.platform_role\)/);
  assert.doesNotMatch(access, /platform role \$\{account\.platform_role\}/);
});

ok('membership role wording is consistent (Organization Admin/Member)', () => {
  for (const p of [
    'src/features/organizations/MembershipForm.tsx',
    'src/features/organizations/MembershipActions.tsx',
    'src/app/AppShell.tsx',
  ]) {
    assert.doesNotMatch(read(p), /NGO admin/, `${p} must not say "NGO admin"`);
  }
  assert.match(read('src/features/organizations/MembershipForm.tsx'), /Organization Admin/);
  assert.match(read('src/features/organizations/MembershipActions.tsx'), /Organization Member/);
  // Project team options already use the canonical titles.
  const team = read('src/features/projects/ProjectTeamWorkspace.tsx');
  assert.match(team, /<option value="project_manager">Project Manager<\/option>/);
  assert.match(team, /<option value="area_focal_person">Area Focal Person<\/option>/);
});

ok('docs/USER-TYPES.md is the canonical taxonomy', () => {
  assert.ok(existsSync('docs/USER-TYPES.md'));
  const doc = read('docs/USER-TYPES.md');
  for (const needle of [
    'FieldWorker', 'Organization Head (CEO / President)', 'Organization Focal Persons',
    'Area Manager', 'Team Leader', 'Project Survey Lead', 'FieldLance Staff',
    'volunteer_manager', 'ngo_manager', 'survey_manager', 'auditor',
    'Platform Survey Ops', 'Never assign `survey_manager`',
    'beneficiary is a record, not a user', 'several hats',
    'worker_enrollment', 'Suspending the membership',
    'Two-door signup', 'invited/assigned by their organization',
    'promoted by a Super Admin only', 'metadata-only',
    'Global `audit_events` read', 'strictly capability-matched',
    'no role is deleted',
  ]) assert.ok(doc.includes(needle), `USER-TYPES.md mentions: ${needle}`);
});

ok('docs/PERMISSIONS.md hosted state is truthful (00920-00940 pushed, F3 closed)', () => {
  const doc = read('docs/PERMISSIONS.md');
  assert.doesNotMatch(doc, /00940 is repo-only/);
  assert.doesNotMatch(doc, /00920\/00930 were merged repo-only/);
  assert.doesNotMatch(doc, /F3 confirmation .* pending/);
  assert.match(doc, /through 00940 \(incl\. 00920, 00930 and 00940\) were owner-pushed/);
  assert.match(doc, /F3 closed 2026-12-28/);
  // No overclaim: authenticated verification stays explicitly unverified.
  assert.match(doc, /authenticated end-to-end behaviour remain unverified/);
  assert.match(doc, /\[User types\]\(USER-TYPES\.md\)/);
});

ok('specialist roles retained; staff nav capability-matched (step 1, 2026-12-29)', () => {
  const cap = read('src/app/capabilityContract.ts');
  assert.match(cap, /staffRoles = new Set\(\['admin', 'super_admin', 'volunteer_manager', 'ngo_manager', 'auditor', 'survey_manager'\]\)/);
  // Superseded pin: Partner NGOs/Survey projects/Verification were once
  // pushed for every staff role; step 1 gates each on its capability.
  assert.doesNotMatch(cap, /pages\.push\('Partner NGOs', 'Survey projects', 'Verification'\)/);
  assert.match(cap, /reviewOrganizations\) pages\.push\('NGO applications', 'Organization Settings', 'Partner NGOs'\)/);
  assert.match(cap, /manageSurveys\) pages\.push\('Survey projects'\)/);
});

console.log(`\n${passed} user-types label checks passed`);
