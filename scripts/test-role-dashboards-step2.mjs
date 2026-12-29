import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  dashboardScopeLabel,
  dashboardSections,
  hasDashboardSection,
} from '../src/features/dashboards/roleDashboardModel.ts';
import { getAuthorizedNavigationPages, getCapabilityContract } from '../src/app/capabilityContract.ts';

const read = (path) => readFileSync(path, 'utf8');
const pkg = JSON.parse(read('package.json'));
let passed = 0;
function ok(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

const staffCaps = (platformRole) => getCapabilityContract({
  platformRole, staffWorkspace: true, organizationWorkspace: false,
  projectWorkspace: false, projectRole: null, ownsWorkspaceProject: false,
});
const staffSections = (role) => {
  const caps = staffCaps(role);
  return dashboardSections({
    kind: 'staff', platformRole: role,
    canReviewFieldWorkers: caps.reviewFieldWorkers,
    canReviewOrganizations: caps.reviewOrganizations,
    canManageSurveys: caps.manageSurveys,
    canManageFinance: caps.manageFinance,
  });
};

ok('step 2 test is registered in package.json', () => {
  assert.equal(pkg.scripts['test:role-dashboards-step2'],
    'node --experimental-strip-types scripts/test-role-dashboards-step2.mjs');
  assert.match(pkg.scripts.test, /test:role-dashboards-step2/);
});

ok('fieldworker dashboard sections cover assignments to certificates', () => {
  assert.deepEqual(dashboardSections({ kind: 'personal' }),
    ['assignments', 'invitations', 'attendance', 'payables-wallet', 'profile', 'offline-sync', 'certificates']);
});

ok('organization head dashboard sections cover projects to compliance', () => {
  assert.deepEqual(dashboardSections({ kind: 'organization' }),
    ['projects', 'team-focal', 'approvals', 'finance', 'operating-areas', 'compliance-documents']);
});

ok('focal person and project manager never get a finance section', () => {
  for (const projectRole of ['area_focal_person', 'project_manager']) {
    for (const canManageProjectFinance of [false, true]) {
      const sections = dashboardSections({ kind: 'project', projectRole, canManageProjectFinance });
      assert.deepEqual(sections, ['project-tasks', 'survey-progress', 'cases-area', 'team-area'], projectRole);
      assert(!hasDashboardSection(sections, 'finance'), projectRole);
    }
  }
  // Owning organization admin (no project assignment) keeps project finance.
  assert(hasDashboardSection(
    dashboardSections({ kind: 'project', projectRole: null, canManageProjectFinance: true }), 'finance'));
  assert(!hasDashboardSection(
    dashboardSections({ kind: 'project', projectRole: null, canManageProjectFinance: false }), 'finance'));
});

ok('auditor gets platform health and metadata audit, no review queue', () => {
  assert.deepEqual(staffSections('auditor'), ['platform-health', 'audit-recent']);
});

ok('specialist staff see only their own queue', () => {
  assert.deepEqual(staffSections('volunteer_manager'), ['volunteer-review-queue']);
  assert.deepEqual(staffSections('ngo_manager'), ['organization-review-queue']);
  assert.deepEqual(staffSections('survey_manager'), ['survey-review-queue']);
});

ok('admin and super admin get every queue plus health and audit', () => {
  for (const role of ['admin', 'super_admin']) {
    assert.deepEqual(staffSections(role), [
      'volunteer-review-queue', 'organization-review-queue', 'survey-review-queue',
      'finance-queue', 'platform-health', 'audit-recent',
    ], role);
  }
});

ok('dashboard links stay inside the step 1 authorized pages', () => {
  // Every page a dashboard card navigates to must be authorized for that
  // workspace kind / staff role in the Step 1 matrix.
  const personal = getAuthorizedNavigationPages({ kind: 'personal', capabilities: staffCaps('volunteer') });
  for (const page of ['My Assigned Surveys', 'Invitations', 'My Attendance', 'My Timesheets',
    'Workforce payables', 'E-Wallets & withdrawals', 'My profile', 'Reputation & Certificates',
    'Available Opportunities', 'My Applications', 'Task Center', 'Notifications', 'Private documents']) {
    assert(personal.includes(page), `personal ${page}`);
  }
  const organization = getAuthorizedNavigationPages({ kind: 'organization', capabilities: staffCaps('volunteer') });
  for (const page of ['Survey projects', 'Workforce marketplace', 'Project team', 'Organization Settings',
    'Beneficiary cases', 'Assistance ledger', 'Workforce payables', 'Project funding',
    'Task Center', 'Data sharing', 'Notifications']) {
    assert(organization.includes(page), `organization ${page}`);
  }
  const staffTargets = {
    volunteer_manager: ['Volunteers', 'Task Center'],
    ngo_manager: ['NGO applications', 'Partner NGOs', 'Task Center'],
    survey_manager: ['Survey projects', 'Survey review', 'Workforce marketplace', 'Beneficiary cases', 'Task Center'],
    auditor: ['Reports & Analytics', 'Activity', 'Task Center'],
    admin: ['NGO applications', 'Volunteers', 'Survey projects', 'Survey review', 'Withdrawal operations',
      'Project funding', 'Reports & Analytics', 'Activity', 'Task Center'],
  };
  for (const [role, pages] of Object.entries(staffTargets)) {
    const allowed = getAuthorizedNavigationPages({ kind: 'staff', capabilities: staffCaps(role) });
    for (const page of pages) assert(allowed.includes(page), `${role} ${page}`);
  }
  // Focal project nav has no finance page at all.
  const focal = getAuthorizedNavigationPages({
    kind: 'project', capabilities: staffCaps('volunteer'), projectRole: 'area_focal_person',
  });
  for (const page of ['Project funding', 'Workforce payables', 'Assistance ledger']) {
    assert(!focal.includes(page), `focal ${page}`);
  }
});

ok('scope labels name what each dashboard counts', () => {
  assert.equal(dashboardScopeLabel('personal'), 'Your account only');
  assert.equal(dashboardScopeLabel('organization', 'Acme'), 'Organization: Acme');
  assert.equal(dashboardScopeLabel('project', 'Survey A'), 'Project: Survey A');
  assert.match(dashboardScopeLabel('staff'), /server-scoped/);
});

ok('fieldworker dashboard wires exact counts and honest wallet state', () => {
  const source = read('src/features/workforce/FieldWorkerDashboard.tsx');
  assert.match(source, /dashboardSections\(\{ kind: "personal" \}\)/);
  assert.match(source, /from\("work_invitations"\)\.select\("id", \{ count: "exact", head: true \}\)/);
  assert.match(source, /"attendance_workspace"/);
  assert.match(source, /from\("field_worker_certificates"\)\.select\("id", \{ count: "exact", head: true \}\)/);
  assert.match(source, /surveyQueueSummary\(userId\)/);
  assert.match(source, /mock-verified wallets are quarantined/);
  assert.match(source, /aria-labelledby="fw-dashboard-attendance"/);
  assert.match(source, /aria-labelledby="fw-dashboard-certificates"/);
});

ok('organization dashboard wires team, approvals, finance, areas, compliance', () => {
  const source = read('src/features/organizations/OrganizationDashboard.tsx');
  assert.match(source, /dashboardSections\(\{ kind: "organization" \}\)/);
  assert.match(source, /rpc\("organization_team"/);
  assert.match(source, /staffCount\("area_focal_person"\)/);
  assert.match(source, /organization_compliance_documents/);
  assert.match(source, /rpc\("operational_report", \{ p_org: organization\.id, p_kind: "finance" \}\)/);
  assert.match(source, /from\("organization_areas"\)\.select\("geography_id", \{ count: "exact", head: true \}\)/);
  for (const id of ['org-dashboard-team', 'org-dashboard-approvals', 'org-dashboard-finance', 'org-dashboard-compliance']) {
    assert(source.includes(`aria-labelledby="${id}"`), id);
  }
});

ok('staff dashboard gates queues, health and metadata-only audit', () => {
  const source = read('src/features/operations/FieldLanceStaffDashboard.tsx');
  assert.match(source, /dashboardSections\(\{\s*kind: "staff"/);
  assert.match(source, /showPlatformHealth && <Metric/);
  assert.match(source, /from\("audit_events"\)\.select\("id,action,created_at"\)/);
  assert.doesNotMatch(source, /audit_events"\)\.select\("\*"\)/);
  assert.match(source, /metadata-only/);
  assert.match(source, /if \(showAuditRecent\) quickActions\.push\(\["Activity"/);
});

ok('project overview gates finance by section and scopes focal cases', () => {
  const overview = read('src/features/projects/ProjectOverview.tsx');
  assert.match(overview, /dashboardSections\(\{ kind: "project", projectRole, canManageProjectFinance: canManageFinance \}\)/);
  assert.match(overview, /if \(showFinance\) \{/);
  assert.match(overview, /\{showFinance && <button/);
  assert.doesNotMatch(overview, /\{canManageFinance && <button/);
  assert.match(overview, /"my_delegated_case_queue"/);
  assert.match(overview, /"operational_task_queue"/);
  const workspace = read('src/features/projects/ProjectWorkspace.tsx');
  assert.match(workspace, /projectRole=\{projectRole\}/);
});

ok('shell keeps generic recent activity off the staff dashboard', () => {
  const shell = read('src/app/AppShell.tsx');
  assert.match(shell, /\{!poem && <section className="panel">\s*<div className="panel-title">\s*<h2>Recent activity<\/h2>/);
  // Workspace switch remounts content per scope, so the dashboard changes.
  assert.match(shell, /key=\{`\$\{session\.user\.id\}:\$\{scope\}:/);
});

ok('no migration and no server authority change in step 2', () => {
  const migrations = readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql')).sort();
  assert.equal(migrations.length, 123);
  assert.equal(migrations[migrations.length - 1], '20261013000940_survey_consent_ordering.sql');
});

console.log(`\n${passed} FieldLance step 2 role dashboard scenarios passed.`);
