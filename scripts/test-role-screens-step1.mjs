import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  getAuthorizedNavigationPages,
  getAuthorizedProjectTabs,
  getCapabilityContract,
  hasProjectWorkspaceAccess,
} from '../src/app/capabilityContract.ts';
import { getMobileNavigation, getNavigationGroups } from '../src/app/navigation.ts';

const read = (path) => readFileSync(path, 'utf8');
const pkg = JSON.parse(read('package.json'));
let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

const caps = (platformRole, overrides = {}) => getCapabilityContract({
  platformRole,
  staffWorkspace: true,
  organizationWorkspace: false,
  projectWorkspace: false,
  projectRole: null,
  ownsWorkspaceProject: false,
  ...overrides,
});
const staffPages = (role, dev = false) =>
  getAuthorizedNavigationPages({ kind: 'staff', capabilities: caps(role), dev });
const sorted = (pages) => [...pages].sort();

ok('step 1 test is registered in package.json', () => {
  assert.equal(pkg.scripts['test:role-screens-step1'],
    'node --experimental-strip-types scripts/test-role-screens-step1.mjs');
  assert.match(pkg.scripts.test, /test:role-screens-step1/);
});

ok('auditor nav is capability-matched: no Partner NGOs, Survey projects or Verification', () => {
  assert.deepEqual(sorted(staffPages('auditor')),
    sorted(['Reports & Analytics', 'Overview', 'Task Center', 'Notifications', 'Activity']));
});

ok('specialist staff nav shows only their own area plus scoped base pages', () => {
  assert.deepEqual(sorted(staffPages('volunteer_manager')), sorted([
    'Reports & Analytics', 'Overview', 'Task Center', 'Volunteers',
    'Reputation & Certificates', 'Verification', 'Notifications', 'Activity',
  ]));
  assert.deepEqual(sorted(staffPages('ngo_manager')), sorted([
    'Reports & Analytics', 'Overview', 'Task Center', 'NGO applications',
    'Organization Settings', 'Partner NGOs', 'Verification', 'Geography',
    'Notifications', 'Activity',
  ]));
  assert.deepEqual(sorted(staffPages('survey_manager')), sorted([
    'Reports & Analytics', 'Overview', 'Task Center', 'Survey projects', 'Verification',
    'Survey review', 'Project governance', 'Survey templates', 'Canonical registry',
    'Beneficiary cases', 'Assistance ledger', 'Data sharing', 'Workforce marketplace',
    'Notifications', 'Activity',
  ]));
});

ok('admin and super_admin keep the full staff nav (sandbox dev-only)', () => {
  const admin = staffPages('admin');
  for (const page of ['Partner NGOs', 'Survey projects', 'Verification', 'Volunteers',
    'NGO applications', 'Survey review', 'Project funding', 'Withdrawal operations',
    'Memberships', 'Geography']) assert(admin.includes(page), page);
  assert(!admin.includes('Accounts'));
  assert(!admin.includes('E-Wallet sandbox'));
  const superDev = staffPages('super_admin', true);
  assert(superDev.includes('Accounts'));
  assert(superDev.includes('E-Wallet sandbox'));
  assert(!staffPages('super_admin').includes('E-Wallet sandbox'));
});

ok('personal, organization, onboarding and access nav stay in their boundaries', () => {
  const neutral = caps('volunteer', { staffWorkspace: false });
  const personal = getAuthorizedNavigationPages({ kind: 'personal', capabilities: neutral });
  for (const page of ['My profile', 'Partner NGOs', 'Survey projects', 'Verification',
    'My Assigned Surveys', 'E-Wallets & withdrawals']) assert(personal.includes(page), page);
  for (const page of ['Accounts', 'Memberships', 'NGO applications', 'Survey review',
    'Withdrawal operations', 'Project workspace', 'Beneficiary cases']) {
    assert(!personal.includes(page), page);
  }
  const organization = getAuthorizedNavigationPages({ kind: 'organization', capabilities: neutral });
  for (const page of ['Overview', 'Survey projects', 'Project team', 'Volunteers',
    'Beneficiary cases', 'Assistance ledger', 'Project funding']) {
    assert(organization.includes(page), page);
  }
  for (const page of ['My profile', 'Partner NGOs', 'Verification', 'Accounts',
    'Survey review', 'Withdrawal operations']) assert(!organization.includes(page), page);
  assert.deepEqual(getAuthorizedNavigationPages({ kind: 'onboarding', capabilities: neutral }),
    ['Partner NGO application', 'Notifications']);
  assert.deepEqual(getAuthorizedNavigationPages({ kind: 'access', capabilities: neutral }),
    ['Access status', 'Notifications']);
});

ok('project nav is role-scoped for project_manager, focal person and others', () => {
  const base = { staffWorkspace: false, projectWorkspace: true };
  const manager = getAuthorizedNavigationPages({
    kind: 'project', capabilities: caps('volunteer', base), projectRole: 'project_manager',
  });
  assert.deepEqual(sorted(manager), sorted([
    'Project workspace', 'Reports & Analytics', 'Task Center', 'Survey projects',
    'Recruitment', 'Beneficiary cases', 'Assistance ledger', 'Notifications', 'Activity',
  ]));
  const focal = getAuthorizedNavigationPages({
    kind: 'project', capabilities: caps('volunteer', base), projectRole: 'area_focal_person',
  });
  assert.deepEqual(sorted(focal), sorted([
    'Project workspace', 'Reports & Analytics', 'Task Center', 'Survey projects',
    'Beneficiary cases', 'Notifications', 'Activity',
  ]));
  const other = getAuthorizedNavigationPages({
    kind: 'project', capabilities: caps('volunteer', base), projectRole: 'member',
  });
  for (const page of ['Recruitment', 'Beneficiary cases', 'Assistance ledger']) {
    assert(!other.includes(page), page);
  }
});

ok('mobile staff tabs and sidebar groups never surface unauthorized pages', () => {
  const targets = (role) => getMobileNavigation('staff', staffPages(role)).map((item) => item.target);
  assert.deepEqual(targets('auditor'), ['Overview', 'Task Center', 'Notifications']);
  assert.deepEqual(targets('volunteer_manager'), ['Overview', 'Task Center', 'Notifications']);
  assert.deepEqual(targets('ngo_manager'), ['Overview', 'Partner NGOs', 'Task Center', 'Notifications']);
  assert.deepEqual(targets('survey_manager'), ['Overview', 'Survey projects', 'Task Center', 'Notifications']);
  for (const role of ['admin', 'super_admin', 'volunteer_manager', 'ngo_manager', 'auditor', 'survey_manager']) {
    const pages = staffPages(role);
    const grouped = getNavigationGroups('staff', pages).flatMap((group) => group.pages);
    assert.deepEqual(sorted(grouped), sorted(pages), role);
    assert(!getNavigationGroups('staff', pages).some((group) => group.label === 'Other tools'), role);
  }
});

ok('project workspace opens only with a relationship capability', () => {
  const open = (role, overrides = {}) => hasProjectWorkspaceAccess({
    organizationWorkspace: false, projectWorkspace: false, capabilities: caps(role), ...overrides,
  });
  for (const role of ['auditor', 'volunteer_manager', 'ngo_manager', 'volunteer']) {
    assert.equal(open(role), false, role);
  }
  for (const role of ['survey_manager', 'admin', 'super_admin']) {
    assert.equal(open(role), true, role);
  }
  assert.equal(open('volunteer', { organizationWorkspace: true }), true);
  assert.equal(open('volunteer', { projectWorkspace: true }), true);
});

ok('project tabs follow relationship: focal read-only area, manager, owner, survey ops', () => {
  const readTabs = ['reports', 'overview', 'team', 'field-work', 'map', 'responses', 'governance', 'documents'];
  const focal = getAuthorizedProjectTabs(caps('volunteer', {
    staffWorkspace: false, projectWorkspace: true, projectRole: 'area_focal_person',
  }));
  assert.deepEqual(sorted(focal), sorted(readTabs));
  for (const tab of ['recruitment', 'cases', 'finance', 'activity']) assert(!focal.includes(tab), tab);

  const managerTabs = [...readTabs, 'recruitment', 'cases', 'activity'];
  const projectManager = getAuthorizedProjectTabs(caps('volunteer', {
    staffWorkspace: false, projectWorkspace: true, projectRole: 'project_manager',
  }));
  assert.deepEqual(sorted(projectManager), sorted(managerTabs));
  assert(!projectManager.includes('finance'));

  const surveyOps = getAuthorizedProjectTabs(caps('survey_manager'));
  assert.deepEqual(sorted(surveyOps), sorted(managerTabs));
  assert(!surveyOps.includes('finance'));

  const owner = getAuthorizedProjectTabs(caps('volunteer', {
    staffWorkspace: false, organizationWorkspace: true, ownsWorkspaceProject: true,
  }));
  assert.deepEqual(sorted(owner), sorted([...managerTabs, 'finance']));

  for (const role of ['admin', 'super_admin']) {
    assert.deepEqual(sorted(getAuthorizedProjectTabs(caps(role))),
      sorted([...managerTabs, 'finance']), role);
  }
});

ok('staff without a project relationship get no project tabs at all', () => {
  for (const role of ['auditor', 'volunteer_manager', 'ngo_manager', 'volunteer']) {
    assert.deepEqual(getAuthorizedProjectTabs(caps(role)), [], role);
  }
});

ok('shell, project workspace and in-screen actions consume the contract', () => {
  const shell = read('src/app/AppShell.tsx');
  assert.match(shell, /hasProjectWorkspaceAccess\(\{organizationWorkspace, projectWorkspace: projectScope, capabilities\}\)/);
  assert.match(shell, /allowedTabs=\{getAuthorizedProjectTabs\(capabilities\)\}/);
  assert.doesNotMatch(shell, /organizationWorkspace \|\| poem \|\| projectScope/);
  assert.match(shell, /readOnlyUnlessOwn=\{Boolean\(poem && account\.platform_role === "auditor"\)\}/);

  const workspace = read('src/features/projects/ProjectWorkspace.tsx');
  for (const tab of ['reports', 'overview', 'team', 'recruitment', 'field-work', 'map',
    'responses', 'cases', 'finance', 'governance', 'documents', 'activity']) {
    assert(workspace.includes(`canOpenTab("${tab}")`), tab);
  }
  assert.doesNotMatch(workspace, /review=\{true\}/);
  assert.match(workspace, /allowedTabs\.includes\(routeTab\)/);

  const dashboard = read('src/features/operations/FieldLanceStaffDashboard.tsx');
  assert.match(dashboard, /if \(canManageSurveys\) quickActions\.push\(\["Survey projects"/);
  assert.doesNotMatch(dashboard, /^\s*quickActions\.push\(\["Survey projects"/m);

  const tasks = read('src/features/operations/TaskCenter.tsx');
  assert.match(tasks, /canOpenSource\(task\)/);
  assert.match(tasks, /canActOnTask\(task\)/);

  const verification = read('src/features/verification/VerificationWorkspace.tsx');
  assert.match(verification, /visibleKinds\.map/);
  assert.doesNotMatch(verification, /\{kinds\.map/);
});

ok('no migration and no server authority change in step 1', () => {
  const migrations = readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql')).sort();
  assert.equal(migrations.length, 123);
  assert.equal(migrations[migrations.length - 1], '20261013000940_survey_consent_ordering.sql');
});

console.log(`\n${passed} FieldLance step 1 role-based screens scenarios passed.`);
