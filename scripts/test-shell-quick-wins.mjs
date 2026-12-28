// Shell quick wins (src/app audit 2026-12-28): cross-person profile race
// guard, package.json out of the bundle, always-mounted gating, 30s tick
// auth round-trip, Notifications reachability in onboarding/access, and
// dead-file removal. Frontend only; no migration.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { parseAppRoute, routePath } from '../src/app/routes.ts';

const read = (p) => readFileSync(p, 'utf8');
let passed = 0;
const ok = (name, fn) => { fn(); passed += 1; console.log(`PASS ${name}`); };

ok('Notifications round-trips in onboarding and access workspaces', () => {
  for (const [scope, home, homePath, notificationsPath] of [
    ['onboarding', 'Partner NGO application', '/onboarding/organization', '/onboarding/organization/notifications'],
    ['access', 'Access status', '/access', '/access/notifications'],
  ]) {
    assert.equal(routePath({ scope, page: 'Notifications' }), notificationsPath);
    const parsed = parseAppRoute(notificationsPath);
    assert.equal(parsed.scopeHint, scope);
    assert.equal(parsed.page, 'Notifications', `${scope} notifications must not bounce home`);
    assert.equal(routePath({ scope, page: home }), homePath);
    assert.equal(parseAppRoute(homePath).page, home);
  }
  assert.equal(parseAppRoute('/access/notifications/extra').kind, 'unknown');
  assert.equal(parseAppRoute('/onboarding/organization/bogus').kind, 'unknown');
  assert.equal(parseAppRoute('/access/bogus').kind, 'unknown');
});

ok('volunteer profile loader cannot publish a stale cross-person detail', () => {
  const shell = read('src/app/AppShell.tsx');
  assert.match(shell, /selectedDetailRequest = useRef\(0\)/);
  assert.match(shell, /const request = \+\+selectedDetailRequest\.current/);
  assert.match(shell, /request === selectedDetailRequest\.current/);
  assert.match(shell, /epoch === authorityEpoch\.current/);
  assert.match(shell, /requestScope === scopeRef\.current/);
  assert.match(shell, /selectedRef\.current\?\.user_id === userId/);
  assert.match(shell, /detail\?\.user_id !== userId/);
  // Error path is guarded too, and clearing the selection invalidates.
  assert.match(shell, /catch \(e\) \{\s*if \(!stillCurrent\(\)\) return;/);
  assert.match(shell, /selectedDetailRequest\.current\+\+; setSelectedDetail\(null\)/);
  // Render belt-and-braces: detail fields only for the selected person.
  assert.match(shell, /selectedDetail && selectedDetail\.user_id === selected\.user_id \? selectedDetail\.details/);
  assert.doesNotMatch(shell, /details=\{\(selectedDetail\?\.details/);
});

ok('package.json manifest is not imported into the bundle', () => {
  const version = read('src/app/version.ts');
  assert.doesNotMatch(version, /from\s+["'][^"']*package\.json["']/);
  assert.match(version, /__APP_VERSION__/);
  const vite = read('vite.config.ts');
  assert.match(vite, /define: \{ __APP_VERSION__: JSON\.stringify\(appVersion\) \}/);
  assert.match(vite, /package\.json/, 'version still sourced from package.json at build time');
});

ok('always-mounted components are gated and inbox is extracted', () => {
  const shell = read('src/app/AppShell.tsx');
  assert.match(shell, /\{access\.worker && <Suspense fallback=\{<span role=\"status\">Checking sync…<\/span>\}><SurveySyncStatus/);
  assert.match(shell, /import\("\.\.\/features\/organizations\/OrganizationInvitationInbox"\)/);
  assert.doesNotMatch(shell, /OrganizationSettings"\)\.then\(m=>\(\{default:m\.OrganizationInvitationInbox\}\)\)/);
  assert.match(shell, /\["Overview","Invitations","Notifications","Partner NGO application","Access status"\]\.includes\(page\) && <Suspense fallback=\{null\}><OrganizationInvitationInbox/);
  const settings = read('src/features/organizations/OrganizationSettings.tsx');
  assert.doesNotMatch(settings, /export function OrganizationInvitationInbox/);
  const inbox = read('src/features/organizations/OrganizationInvitationInbox.tsx');
  assert.match(inbox, /export function OrganizationInvitationInbox/);
  assert.doesNotMatch(inbox, /from '[^']*(?:documentQuarantine|OrganizationSettings)'/);
  // Eager page-gated panels are lazy now.
  for (const name of ['Documents', 'ExperiencePanel', 'InvitationsPanel', 'ReputationCertificates', 'MfaSecurityPanel', 'ConsentRetentionPanel']) {
    assert.match(shell, new RegExp(`const ${name}=lazy\\(`), `${name} lazy`);
    assert.doesNotMatch(shell, new RegExp(`import \\{ ?${name} ?\\} from`), `${name} not eager`);
  }
});

ok('30s sync tick does no auth round-trip with an empty queue or hidden tab', () => {
  const store = read('src/features/surveys/offlineSurveyStore.ts');
  const queueAt = store.indexOf('const rows = await queueRows(ownerId);', store.indexOf('async function syncQueueOnce'));
  const authAt = store.indexOf('db.auth.getUser()', store.indexOf('async function syncQueueOnce'));
  assert.ok(queueAt > -1 && authAt > queueAt, 'queue is read before getUser');
  assert.match(store, /if \(!rows\.some\(\(row\) => row\.state === "pending"/);
  const status = read('src/features/surveys/SurveySyncStatus.tsx');
  assert.match(status, /document\.visibilityState==='visible'\)void sync\(\)/);
  assert.match(status, /visibilitychange/);
});

ok('dead entryIntent and workspacePermissions modules are removed', () => {
  assert.equal(existsSync('src/features/auth/entryIntent.ts'), false);
  assert.equal(existsSync('src/features/projects/workspacePermissions.ts'), false);
  // The real team-permission contract lives in capabilityContract.
  assert.match(read('src/app/capabilityContract.ts'), /manageWorkspaceTeam: manageSurveys \|\| input\.ownsWorkspaceProject/);
});

console.log(`\n${passed} shell quick-win scenarios passed.`);
