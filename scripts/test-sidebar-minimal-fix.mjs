import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getAuthorizedNavigationPages, getCapabilityContract } from '../src/app/capabilityContract.ts';
import { getNavigationGroups } from '../src/app/navigation.ts';

const read = (path) => readFileSync(path, 'utf8');
const pkg = JSON.parse(read('package.json'));
const shell = read('src/app/AppShell.tsx');
const navigation = read('src/app/navigation.ts');
const css = read('src/styles/fieldlance-2420.css');
const layout = read('src/components/layout/SidebarNavigation.tsx');
const baseCss = read('src/style.css');
let passed = 0;
function ok(name, fn) { fn(); passed += 1; console.log(`PASS ${name}`); }

function caps(platformRole) {
  return getCapabilityContract({
    platformRole, staffWorkspace: true, organizationWorkspace: false,
    projectWorkspace: false, projectRole: null, ownsWorkspaceProject: false,
  });
}

ok('sidebar minimal-fix test is registered', () => {
  assert.equal(pkg.scripts['test:sidebar-minimal-fix'],
    'node --experimental-strip-types scripts/test-sidebar-minimal-fix.mjs');
  assert.ok(pkg.scripts.test.includes('test:sidebar-minimal-fix'));
});

ok('dead legacy navigationGroups export is gone', () => {
  assert.ok(!/export const navigationGroups/.test(navigation));
  assert.ok(!shell.includes('navigationGroups'));
});

ok('every authorized page is grouped (no Other tools) for all workspace kinds', () => {
  const cases = [
    ['personal', caps('volunteer')],
    ['organization', caps('ngo_admin')],
    ['onboarding', caps('volunteer')],
    ['access', caps('volunteer')],
    ['staff', caps('super_admin')],
    ['staff', caps('auditor')],
    ['staff', caps('volunteer_manager')],
    ['staff', caps('ngo_manager')],
    ['staff', caps('survey_manager')],
    ['staff', caps('admin')],
  ];
  for (const [kind, capabilities] of cases) {
    const pages = getAuthorizedNavigationPages({ kind, capabilities, dev: true });
    const groups = getNavigationGroups(kind, pages);
    assert.ok(!groups.some((g) => g.label === 'Other tools'), `${kind} has ungrouped pages`);
    assert.deepEqual(groups.flatMap((g) => g.pages).sort(), [...pages].sort(), kind);
  }
  for (const projectRole of ['project_manager', 'area_focal_person', undefined]) {
    const pages = getAuthorizedNavigationPages({ kind: 'project', capabilities: caps('volunteer'), projectRole });
    const groups = getNavigationGroups('project', pages);
    assert.ok(!groups.some((g) => g.label === 'Other tools'), `project ${projectRole}`);
  }
});

ok('auditor visibility capability-matched (step 1 owner decision 2026-12-29)', () => {
  const pages = getAuthorizedNavigationPages({ kind: 'staff', capabilities: caps('auditor') });
  for (const page of ['Reports & Analytics', 'Overview', 'Task Center', 'Notifications', 'Activity']) {
    assert.ok(pages.includes(page), `auditor sees ${page}`);
  }
  for (const page of ['Partner NGOs', 'Survey projects', 'Verification', 'Accounts', 'Memberships', 'Withdrawal operations', 'Geography', 'NGO applications']) {
    assert.ok(!pages.includes(page), `auditor does not see ${page}`);
  }
});

ok('Access status stays the access-workspace panel item (documented pseudo-page)', () => {
  // Audit F-5: item re-shows the access panel; removing it would leave the
  // access workspace with Notifications only. Kept intentionally.
  assert.deepEqual(getAuthorizedNavigationPages({ kind: 'access', capabilities: caps('volunteer') }),
    ['Access status', 'Notifications']);
  assert.ok(shell.includes('No operational workspace is currently available'));
});

ok('account actions regrouped with distinct icons', () => {
  const footer = layout.slice(layout.indexOf('export function AccountActionsMenu'));
  const order = ['Security (MFA)', 'Privacy & consent', 'account-divider', 'label="Sign out"',
    'Sign out other devices', 'Sign out all devices'];
  let at = -1;
  for (const marker of order) {
    const next = footer.indexOf(marker);
    assert.ok(next > at, `${marker} in order`);
    at = next;
  }
  assert.ok(footer.includes('icon={KeyRound}'), 'MFA uses KeyRound');
  assert.ok(footer.includes('icon={Lock}'), 'Privacy uses Lock');
  assert.ok(footer.includes('icon={MonitorSmartphone} iconSize={15}'), 'other devices uses MonitorSmartphone');
  assert.ok(!footer.includes('ShieldCheck'), 'no ShieldCheck in account actions');
  assert.ok(footer.includes('logout-secondary logout-danger'), 'all-devices is secondary/danger');
  assert.ok(footer.includes('icon={LogOut}'), 'sign out uses LogOut');
  assert.ok(footer.includes('icon={Power} iconSize={15}'), 'all-devices uses Power, distinct from LogOut');
  assert.equal((footer.match(/icon=\{LogOut\}/g) || []).length, 1, 'LogOut used once in account actions');
  assert.ok(footer.includes('role="group" aria-label="Account"'));
});

ok('identity and sign out pinned in sticky footer; trust card not on staff', () => {
  assert.ok(layout.includes('className="sidebar-footer"'));
  assert.ok(shell.includes('<AccountActionsMenu'));
  assert.ok(css.includes('.sidebar-footer{position:sticky;bottom:0'));
  assert.ok(shell.includes('{!poem && <div className="trust">'));
});

ok('single workspace renders static label, dropdown only with 2+', () => {
  assert.ok(shell.includes("access.workspaces.length + (scope === 'access' ? 1 : 0) <= 1"));
  assert.ok(shell.includes('className="workspace-static"'));
  assert.ok(css.includes('.sidebar .workspace-static'));
  // identity no longer duplicates the workspace label
  assert.ok(shell.includes('detail={account.email || currentWorkspaceLabel}'));
});

ok('nav touch target 44px on coarse pointers', () => {
  assert.ok(/@media\(pointer:coarse\)\{\s*\.sidebar nav \.nav-item\{min-height:44px\}/.test(css));
});

ok('nav icon monotony reduced', () => {
  const iconFn = shell.slice(shell.indexOf('function navigationIcon'), shell.indexOf('function mobileNavigationIcon'));
  assert.ok((iconFn.match(/return Users;/g) || []).length === 1, 'Users used once');
  assert.ok(!iconFn.includes('return ShieldCheck'), 'ShieldCheck no longer a nav icon');
});

ok('account menu is a compact popover; rail fly-out keeps labels; email not capitalized', () => {
  // Footer holds only the identity toggle; actions overlay above it, so
  // navigation gains the freed ~200px at 700/800px viewport heights.
  assert.ok(css.includes('.sidebar .account-toggle{width:100%;min-height:52px'));
  assert.ok(css.includes('.sidebar .account-menu{position:absolute;left:0;right:0;bottom:calc(100% + 6px)'));
  assert.ok(css.includes('max-height:calc(100dvh - 120px)'), 'panel scrolls instead of overflowing short viewports');
  assert.ok(css.includes('.nav-collapsed .sidebar .account-menu{left:calc(100% + 10px);right:auto;bottom:0;width:248px}'));
  assert.ok(css.includes('.nav-collapsed .sidebar .account-menu .logout>span{display:inline}'), 'rail menu labels visible');
  assert.ok(css.includes('.nav-collapsed .sidebar .identity-text,.nav-collapsed .sidebar .account-chevron{display:none}'));
  assert.ok(!/\.identity small\{[^}]*text-transform:capitalize/.test(baseCss), 'legacy capitalize removed');
  assert.ok(css.includes('.sidebar .identity small{text-transform:none}'));
  assert.ok(shell.includes('if(window.confirm("Sign out all devices, including this one?"))'), 'all-devices confirm kept');
});

// Rendered behaviour of AccountActionsMenu (same transpile+renderer
// pattern as test-notification-client2414).
{
  const { createRequire } = await import('node:module');
  const ts = (await import('typescript')).default;
  const React = (await import('react')).default;
  const { create, act } = await import('react-test-renderer');
  const require = createRequire(import.meta.url);
  const load = (file, mocks = {}) => {
    const module = { exports: {} };
    const code = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    new Function('require', 'module', 'exports', code)((name) => name in mocks ? mocks[name] : require(name), module, module.exports);
    return module.exports;
  };
  const icon = (name) => { const Icon = () => null; Icon.displayName = name; return Icon; };
  const icons = Object.fromEntries(['ChevronDown','ChevronUp','KeyRound','Lock','LogOut','MonitorSmartphone','Power'].map((n) => [n, icon(n)]));
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => store.has(k) ? store.get(k) : null,
    setItem: (k, v) => store.set(k, String(v)),
  };
  const docHandlers = {};
  globalThis.document = {
    addEventListener: (type, handler) => { docHandlers[type] = handler; },
    removeEventListener: (type) => { delete docHandlers[type]; },
  };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const navigationModule = load('src/app/navigation.ts');
  const { AccountActionsMenu } = load('src/components/layout/SidebarNavigation.tsx', {
    'lucide-react': icons, '../../app/navigation': navigationModule,
  });
  const calls = [];
  let focusCount = 0;
  const props = {
    name: 'Nimra', detail: 'alishunoman@gmail.com', initial: 'N',
    securityOpen: false, privacyOpen: false,
    onSecurity: () => calls.push('security'), onPrivacy: () => calls.push('privacy'),
    onSignOut: () => calls.push('signOut'), onSignOutOtherDevices: () => calls.push('other'),
    onSignOutAllDevices: () => calls.push('all'),
  };
  const render = async () => {
    let view;
    await act(async () => {
      view = create(React.createElement(AccountActionsMenu, props), {
        createNodeMock: (element) => {
          const className = element.props.className || '';
          if (className.includes('sidebar-footer')) return { contains: (node) => node === 'inside' };
          if (className.includes('account-toggle')) return { focus: () => { focusCount += 1; } };
          return {};
        },
      });
    });
    return view;
  };
  const toggleOf = (view) => view.root.findAllByType('button').find((n) => (n.props.className || '').includes('account-toggle'));
  const panelOf = (view) => view.root.findAll((n) => n.props.id === 'account-actions-panel');
  const buttonOf = (view, label) => view.root.findAllByType('button').find((n) => n.props['aria-label'] === label);

  // Default collapsed: identity row only, email exactly as stored.
  let view = await render();
  assert.equal(panelOf(view).length, 0, 'collapsed by default');
  assert.equal(toggleOf(view).props['aria-expanded'], false);
  assert.equal(toggleOf(view).props['aria-controls'], undefined, 'no dangling aria-controls while panel unmounted');
  assert.ok(JSON.stringify(view.toJSON()).includes('alishunoman@gmail.com'), 'email not capitalized');
  assert.ok(!JSON.stringify(view.toJSON()).includes('Alishunoman@Gmail.Com'));

  // Toggle expands: all actions with labels, distinct sign-out icons.
  await act(async () => toggleOf(view).props.onClick());
  assert.equal(panelOf(view).length, 1, 'expanded after toggle');
  assert.equal(toggleOf(view).props['aria-expanded'], true);
  assert.equal(toggleOf(view).props['aria-controls'], 'account-actions-panel');
  assert.equal(store.get('fieldlance-account-actions-expanded'), 'true', 'explicit expand persists');
  for (const label of ['Security (MFA)', 'Privacy & consent', 'Sign out', 'Sign out other devices', 'Sign out all devices']) {
    assert.ok(buttonOf(view, label), `${label} present with label`);
  }
  const iconName = (label) => buttonOf(view, label).children[0].type.displayName;
  assert.equal(iconName('Sign out'), 'LogOut');
  assert.equal(iconName('Sign out all devices'), 'Power');
  assert.notEqual(iconName('Sign out'), iconName('Sign out all devices'));

  // Inside pointerdown keeps it open; outside closes transiently.
  await act(async () => docHandlers.pointerdown({ target: 'inside' }));
  assert.equal(panelOf(view).length, 1, 'inside click keeps menu open');
  await act(async () => docHandlers.pointerdown({ target: 'outside' }));
  assert.equal(panelOf(view).length, 0, 'outside click closes');
  assert.equal(store.get('fieldlance-account-actions-expanded'), 'true', 'outside close does not overwrite preference');

  // Escape closes, stops propagation (mobile drawer stays), refocuses toggle.
  await act(async () => toggleOf(view).props.onClick());
  assert.equal(panelOf(view).length, 1);
  let stopped = false; const focusBefore = focusCount;
  await act(async () => docHandlers.keydown({ key: 'Escape', stopPropagation: () => { stopped = true; } }));
  assert.equal(panelOf(view).length, 0, 'Escape closes');
  assert.ok(stopped, 'Escape does not bubble to drawer handler');
  assert.ok(focusCount > focusBefore, 'focus returns to toggle on Escape');

  // Choosing an action fires it, closes, and refocuses the toggle.
  await act(async () => toggleOf(view).props.onClick());
  await act(async () => buttonOf(view, 'Security (MFA)').props.onClick());
  assert.deepEqual(calls, ['security']);
  assert.equal(panelOf(view).length, 0, 'menu closes after choosing an action');
  await act(async () => toggleOf(view).props.onClick());
  await act(async () => buttonOf(view, 'Sign out all devices').props.onClick());
  assert.deepEqual(calls, ['security', 'all']);
  assert.equal(panelOf(view).length, 0);

  // Second toggle click collapses and persists the collapsed preference.
  await act(async () => toggleOf(view).props.onClick());
  await act(async () => toggleOf(view).props.onClick());
  assert.equal(panelOf(view).length, 0, 'second click collapses');
  assert.equal(store.get('fieldlance-account-actions-expanded'), 'false');
  await act(async () => view.unmount());

  // Persisted expanded preference is honoured on a fresh render.
  store.set('fieldlance-account-actions-expanded', 'true');
  view = await render();
  assert.equal(panelOf(view).length, 1, 'persisted expanded preference opens menu');
  await act(async () => view.unmount());
  passed += 1;
  console.log('PASS rendered account menu toggle/aria/Escape/outside/action/persistence');
}


console.log(`\n${passed} sidebar minimal-fix scenarios passed`);
