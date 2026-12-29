// Step 3 server-authority enforcement (00950): screen hiding is not
// security. Negative tests per role against the final schema:
// cross-org, peer, focal/PM finance, auditor exact-data, specialist
// other-queue, fieldworker other-user, org head other-org — plus the
// legitimate path for each. Also pins the four 00950 gap fixes:
// accounts directory self/admin, organization phone/address RPC-only,
// exact attendance GPS columns RPC-only, areas/programs visibility.
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {schemaDb} from './schema-test-db.mjs';

let passed = 0;
const ok = async (name, fn) => { await fn(); passed += 1; console.log(`PASS ${name}`); };
const db = await schemaDb();
const rows = async (q, p = []) => (await db.query(q, p)).rows;
const one = async (q, p = []) => (await rows(q, p))[0];
const names = ['super','admin','volMgr','ngoMgr','surveyMgr','auditor','ngo','otherNgo','pm','focal','worker','peer','suspended'];
const ids = Object.fromEntries(names.map((n, i) => [n, `95000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`]));
async function as(name) {
  await db.exec('RESET ROLE');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [name ? ids[name] : '']);
  await db.exec(`SET ROLE ${name ? 'authenticated' : 'anon'}`);
}
async function root() {
  await db.exec('RESET ROLE');
  await db.query("select set_config('request.jwt.claim.sub','',false)");
}
const call = async (name, args = []) => (await one(
  `select public.${name}(${args.map((_, i) => '$' + (i + 1)).join(',')}) result`, args)).result;
const deny = (fn, re) => assert.rejects(fn, re);
const count = async (q, p = []) => (await one(q, p)).c;

try {
  for (const [name, id] of Object.entries(ids))
    await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3::jsonb)',
      [id, name + '@example.test', JSON.stringify({full_name: name})]);
  const roles = {super:'super_admin', admin:'admin', volMgr:'volunteer_manager',
    ngoMgr:'ngo_manager', surveyMgr:'survey_manager', auditor:'auditor'};
  for (const [name, role] of Object.entries(roles))
    await db.query('update public.accounts set platform_role=$1 where id=$2', [role, ids[name]]);
  await db.query("update public.accounts set status='suspended' where id=$1", [ids.suspended]);

  await as('super');
  const org = await call('save_organization', [null, {name:'Step3 NGO', status:'active',
    registration_number:'REG-950', contact_person:'Contact Person', email:'org@example.test',
    phone:'+92-300-9500950', address:'Secret Street 950'}]);
  const otherOrg = await call('save_organization', [null, {name:'Other Step3 NGO', status:'active',
    phone:'+92-300-1111111', address:'Other Secret Street'}]);
  const inactiveOrg = await call('save_organization', [null, {name:'Inactive Step3 NGO', status:'inactive'}]);
  await call('set_membership', [org, ids.ngo, 'ngo_admin', 'active']);
  await call('set_membership', [org, ids.pm, 'member', 'active']);
  await call('set_membership', [org, ids.focal, 'member', 'active']);
  await call('set_membership', [otherOrg, ids.otherNgo, 'ngo_admin', 'active']);
  const geo = await call('save_geography', [null, null, 'province', 'Step3 Province', 'S950', 'Fixture', true]);
  const template = await call('publish_survey_template',
    ['Step3 Template', [{id:'need', label:'Need', type:'text', required:true}]]);
  const dates = await one("select ((now() at time zone 'UTC')::date-10)::text start,((now() at time zone 'UTC')::date+60)::text finish");
  const project = await call('create_survey_project',
    [org, 'Step3 Project', template, geo, 100, dates.start, dates.finish, 'Step3 checks', 'v1', 'Explain and obtain consent.']);
  const otherProject = await call('create_survey_project',
    [otherOrg, 'Other Step3 Project', template, geo, 100, dates.start, dates.finish, 'Other checks', 'v1', 'Explain and obtain consent.']);

  await as('ngo');
  await call('assign_project_staff', [project, ids.pm, 'project_manager', [], dates.start, dates.finish]);
  await call('assign_project_staff', [project, ids.focal, 'area_focal_person', [geo], dates.start, dates.finish]);

  await root();
  await db.query("update public.volunteer_profiles set status='verified',geography_id=$1 where user_id in ($2,$3)",
    [geo, ids.worker, ids.peer]);
  await db.query('insert into public.organization_areas(organization_id,geography_id) values($1,$2),($3,$2)',
    [org, geo, inactiveOrg]);
  await db.query("insert into public.organization_programs(organization_id,name) values($1,'Health'),($2,'Health')",
    [org, inactiveOrg]);
  const assignment = (await one(`insert into public.work_assignments(survey_project_id,organization_id,user_id,volunteer_name,organization_name,project_title,source_kind,work_mode,compensation_type,currency,rate,target_surveys,start_date,end_date,terms_note,status,offered_by,responded_at,collection_geography_id)
    values($1,$2,$3,'Worker','Step3 NGO','Step3 Project','shortlist','paid','per_verified_survey','PKR',500,10,$4,$5,'fixture','active',$6,now(),$7) returning id`,
    [project, org, ids.worker, dates.start, dates.finish, ids.ngo, geo])).id;
  const session = (await one(`insert into public.assignment_work_sessions(assignment_id,project_id,organization_id,worker_id,work_date,timezone,location_policy_snapshot,max_accuracy_m_snapshot,check_in_captured_at,effective_check_in_at,start_request_id,status)
    values($1,$2,$3,$4,(now() at time zone 'UTC')::date,'UTC','preferred',100,now(),now(),gen_random_uuid(),'submitted') returning id`,
    [assignment, project, org, ids.worker])).id;
  await db.query(`insert into public.assignment_session_locations(session_id,event_type,latitude,longitude,accuracy_m,permission_state,quality,note,captured_at,request_id)
    values($1,'check_in',25.01,67.01,12,'granted','acceptable','secret gate note',now(),gen_random_uuid())`, [session]);
  const opportunity = (await one(`insert into public.work_opportunities(organization_id,title,description,geography_id,start_date,end_date,reply_by,payment_type,status,created_by,survey_project_id)
    values($1,'Step3 Opportunity','Fixture',$2,$3,$4,now()+interval '7 days','unpaid','open',$5,$6) returning id`,
    [org, geo, dates.start, dates.finish, ids.ngo, project])).id;
  await db.query(`insert into public.work_invitations(opportunity_id,organization_id,user_id,volunteer_name,status,created_by)
    values($1,$2,$3,'Worker','pending',$4)`, [opportunity, org, ids.worker, ids.ngo]);
  await db.query(`insert into public.field_worker_certificates(worker_id,certificate_no,verification_code,certificate_type,title,issued_by)
    values($1,'CERT-950-001','VERIFY-950-SECRET-CODE','custom','Step3 Certificate',$2)`, [ids.worker, ids.ngo]);
  const application = (await one(`insert into public.partner_ngo_applications(applicant_user_id,organization_name,status,submitted_at)
    values($1,'Applicant NGO','submitted',now()) returning id`, [ids.peer])).id;

  await ok('G1 accounts directory is self or platform admin only', async () => {
    for (const who of ['volMgr', 'ngoMgr', 'surveyMgr', 'auditor', 'ngo', 'focal', 'worker']) {
      await as(who);
      const visible = await rows('select id,email from public.accounts');
      assert.deepEqual(visible.map(r => r.id), [ids[who]], `${who} sees only own account`);
    }
    await as('admin');
    assert.ok((await rows('select id from public.accounts')).length >= names.length, 'admin directory works');
    await as(null);
    await deny(() => rows('select id from public.accounts'), /permission denied/i);
  });

  await ok('G2 organization phone/address are RPC-only for entitled callers', async () => {
    for (const who of ['ngo', 'ngoMgr', 'super', 'worker', 'auditor']) {
      await as(who);
      await deny(() => rows('select phone from public.organizations where id=$1', [org]), /permission denied/i);
      await deny(() => rows('select address from public.organizations where id=$1', [org]), /permission denied/i);
      // Directory fields stay readable for active organizations.
      assert.equal((await rows('select id,name,registration_number,contact_person,email from public.organizations where id=$1', [org])).length, 1, who);
    }
    await as('ngo');
    const own = await call('organization_contact_detail', [org]);
    assert.equal(own.phone, '+92-300-9500950');
    assert.equal(own.address, 'Secret Street 950');
    await deny(() => call('organization_contact_detail', [otherOrg]), /administration required/i);
    await as('ngoMgr');
    assert.equal((await call('organization_contact_detail', [org])).phone, '+92-300-9500950');
    for (const who of ['otherNgo', 'focal', 'pm', 'worker', 'auditor', 'volMgr', 'surveyMgr']) {
      await as(who);
      await deny(() => call('organization_contact_detail', [org]), /administration required/i);
    }
  });

  await ok('G3 exact attendance GPS columns are RPC-only, tiered and audited', async () => {
    for (const who of ['worker', 'pm', 'ngo', 'super', 'auditor', 'focal']) {
      await as(who);
      await deny(() => rows('select latitude from public.assignment_session_locations'), /permission denied/i);
      await deny(() => rows('select longitude,accuracy_m,note from public.assignment_session_locations'), /permission denied/i);
    }
    await as('pm');
    assert.ok((await rows('select id,event_type,permission_state,quality from public.assignment_session_locations')).length >= 1,
      'safe metadata under D10a row policy');
    await as('peer');
    assert.equal((await rows('select id from public.assignment_session_locations')).length, 0, 'peer sees no rows');
    // Legitimate exact path: PM attendance workspace, read-audited.
    await root();
    const before = await count("select count(*)::int c from public.exact_gps_read_audit where actor_id=$1 and surface='attendance_workspace'", [ids.pm]);
    await as('pm');
    const w = await call('attendance_workspace', [project, dates.start, dates.finish, null, 0]);
    assert.equal(w.rows[0].check_in_latitude, 25.01);
    await root();
    const after = await count("select count(*)::int c from public.exact_gps_read_audit where actor_id=$1 and surface='attendance_workspace'", [ids.pm]);
    assert.ok(after > before, 'exact read audit-logged');
    // Worker own exact path; focal has no attendance access to the project.
    await as('worker');
    const own = await call('attendance_workspace', [null, dates.start, dates.finish, null, 0]);
    assert.equal(own.rows[0].check_in_latitude, 25.01);
    await as('focal');
    await deny(() => call('attendance_workspace', [project, dates.start, dates.finish, null, 0]),
      /attendance access required/i);
  });

  await ok('G4 areas/programs follow organization visibility and active account', async () => {
    await as('peer');
    assert.equal((await rows('select geography_id from public.organization_areas where organization_id=$1', [org])).length, 1,
      'active organization areas are directory-visible');
    assert.equal((await rows('select geography_id from public.organization_areas where organization_id=$1', [inactiveOrg])).length, 0,
      'inactive organization areas withheld from peers');
    assert.equal((await rows('select name from public.organization_programs where organization_id=$1', [inactiveOrg])).length, 0);
    await as('ngoMgr');
    assert.equal((await rows('select geography_id from public.organization_areas where organization_id=$1', [inactiveOrg])).length, 1,
      'organization review keeps access');
    await as('suspended');
    assert.equal((await rows('select geography_id from public.organization_areas where organization_id=$1', [org])).length, 0,
      'suspended account reads nothing');
  });

  await ok('focal and project manager finance is gated server-side, not just hidden', async () => {
    for (const who of ['focal', 'pm']) {
      await as(who);
      await deny(() => call('operational_report', [null, project, null, null, null, 'finance', null, 0, false]),
        /Report permission required/i);
      await deny(() => call('project_funding_assurance', [project, 'PKR']), /finance access required/i);
      assert.equal(await count('select count(*)::int c from public.finance_journals'), 0, who);
      assert.equal(await count('select count(*)::int c from public.work_payable_units'), 0, who);
      assert.equal(await count('select count(*)::int c from public.project_funding_commitments'), 0, who);
    }
    // Legitimate focal/PM project reporting still works without finance kinds.
    await as('focal');
    const focalReport = await call('operational_report', [null, project, null, null, null, null, null, 0, false]);
    assert.deepEqual([...focalReport.allowed_kinds].sort(), ['projects', 'responses']);
    await as('pm');
    const pmReport = await call('operational_report', [null, project, null, null, null, null, null, 0, false]);
    assert.ok(!pmReport.allowed_kinds.includes('finance') && !pmReport.allowed_kinds.includes('payables'));
    assert.ok(pmReport.allowed_kinds.includes('cases'));
  });

  await ok('org head is own-organization only', async () => {
    await as('ngo');
    assert.equal((await rows('select id from public.survey_projects where id=$1', [otherProject])).length, 0);
    assert.equal((await rows('select id from public.work_assignments where organization_id=$1', [otherOrg])).length, 0);
    await deny(() => call('organization_team', [otherOrg]), /administration required/i);
    await deny(() => call('operational_report', [otherOrg, null, null, null, null, 'finance', null, 0, false]),
      /reporting permission required/i);
    // Legitimate own-org finance report and team still work.
    const finance = await call('operational_report', [org, null, null, null, null, 'finance', null, 0, false]);
    assert.ok(finance.allowed_kinds.includes('finance'));
    assert.ok(Array.isArray(await call('organization_team', [org])));
  });

  await ok('auditor is metadata-only outside the open audit_events decision', async () => {
    await as('auditor');
    const report = await call('operational_report', [null, null, null, null, null, null, null, 0, false]);
    assert.deepEqual([...report.allowed_kinds].sort(), ['organizations', 'projects']);
    await deny(() => call('operational_report', [null, null, null, null, null, 'finance', null, 0, false]),
      /Report permission required/i);
    assert.equal((await rows('select id from public.partner_ngo_applications where id=$1', [application])).length, 0);
    assert.equal((await rows('select user_id from public.volunteer_profiles where user_id=$1', [ids.worker])).length, 0);
    assert.equal((await rows('select id from public.survey_projects where id=$1', [project])).length, 0,
      'no direct project rows for auditor');
    assert.equal(await count('select count(*)::int c from public.finance_journals'), 0);
    await deny(() => rows('select answers from public.survey_responses'), /permission denied/i);
  });

  await ok('specialist staff queues are scoped to their own area', async () => {
    await as('volMgr');
    assert.ok((await rows('select user_id from public.volunteer_profiles where user_id=$1', [ids.worker])).length === 1,
      'own queue works');
    assert.equal((await rows('select id from public.partner_ngo_applications where id=$1', [application])).length, 0,
      'organization queue withheld');
    const volReport = await call('operational_report', [null, null, null, null, null, null, null, 0, false]);
    assert.ok(volReport.allowed_kinds.includes('profiles'));
    assert.ok(!volReport.allowed_kinds.includes('organization_applications'));
    assert.ok(!volReport.allowed_kinds.includes('finance'));

    await as('ngoMgr');
    assert.equal((await rows('select id from public.partner_ngo_applications where id=$1', [application])).length, 1,
      'own queue works');
    assert.equal((await rows('select user_id from public.volunteer_profiles where user_id=$1', [ids.worker])).length, 0,
      'field-worker queue withheld');
    const ngoReport = await call('operational_report', [null, null, null, null, null, null, null, 0, false]);
    assert.ok(ngoReport.allowed_kinds.includes('organization_applications'));
    assert.ok(!ngoReport.allowed_kinds.includes('profiles'));

    await as('surveyMgr');
    assert.equal((await rows('select id from public.survey_projects where id=$1', [project])).length, 1,
      'platform survey ops project scope works');
    assert.equal((await rows('select id from public.partner_ngo_applications where id=$1', [application])).length, 0);
    assert.equal((await rows('select user_id from public.volunteer_profiles where user_id=$1', [ids.worker])).length, 0);
    await deny(() => rows('select answers from public.survey_responses'), /permission denied/i);
    await deny(() => call('project_funding_assurance', [project, 'PKR']), /finance access required/i);
    const surveyReport = await call('operational_report', [null, null, null, null, null, null, null, 0, false]);
    assert.ok(surveyReport.allowed_kinds.includes('responses'));
    assert.ok(!surveyReport.allowed_kinds.includes('finance'));
    assert.ok(!surveyReport.allowed_kinds.includes('profiles'));
  });

  await ok('fieldworker reads own records only, never a peer', async () => {
    await as('peer');
    assert.equal((await rows('select id from public.work_assignments where user_id=$1', [ids.worker])).length, 0);
    assert.equal((await rows('select id from public.work_invitations where user_id=$1', [ids.worker])).length, 0);
    assert.equal((await rows('select id from public.field_worker_certificates where worker_id=$1', [ids.worker])).length, 0);
    await deny(() => call('work_experience_history', [ids.worker, 0]), /Profile access required/i);
    await as('worker');
    assert.equal((await rows('select id from public.work_assignments where user_id=$1', [ids.worker])).length, 1);
    assert.equal((await rows('select id from public.work_invitations where user_id=$1', [ids.worker])).length, 1);
    assert.equal((await rows('select id from public.field_worker_certificates where worker_id=$1', [ids.worker])).length, 1);
    assert.ok(await call('work_experience_history', [ids.worker, 0]));
  });

  await ok('frontend never selects revoked organization columns directly', async () => {
    const shell = readFileSync('src/app/AppShell.tsx', 'utf8');
    const settings = readFileSync('src/features/organizations/OrganizationSettings.tsx', 'utf8');
    const staff = readFileSync('src/features/operations/FieldLanceStaffDashboard.tsx', 'utf8');
    const helper = readFileSync('src/lib/organizationContact.ts', 'utf8');
    for (const source of [shell, settings, staff])
      assert.doesNotMatch(source, /from\(["']organizations["']\)\.select\(["']\*["']\)/);
    assert.match(helper, /ORGANIZATION_DIRECTORY_COLUMNS/);
    assert.doesNotMatch(helper.match(/ORGANIZATION_DIRECTORY_COLUMNS =\s*"([^"]+)"/)[1], /phone|address/);
    assert.match(helper, /organization_contact_detail/);
    assert.match(helper, /PGRST202/, 'pre-migration fallback present');
  });

  await ok('migration head is 00950 at 124 migrations', async () => {
    const migrations = readdirSync('supabase/migrations').filter(n => n.endsWith('.sql')).sort();
    assert.equal(migrations.length, 124);
    assert.equal(migrations.at(-1), '20261013000950_server_authority_step3.sql');
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    assert.equal(pkg.scripts['test:server-authority-step3'],
      'node scripts/test-server-authority-step3.mjs');
    assert.match(pkg.scripts.test, /test:server-authority-step3/);
  });

  console.log(`\n${passed} FieldLance step 3 server-authority scenarios passed.`);
} finally {
  await root().catch(() => {});
  await db.close();
}
