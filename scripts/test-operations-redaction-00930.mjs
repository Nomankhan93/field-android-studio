// Operations redaction 00930 (operations audit HIGH B-03 + MEDIUM
// B-06): column-level SELECT revoked on identity snapshots, DOB,
// sensitive free text and revision snapshots; tier-redacted
// page/detail RPCs (case owner / project manager / org admin exact
// + audit-logged, platform metadata-only without break-glass,
// auditor metadata-only); case follow-up GPS behind the D10a gate
// with survey-consent-withdrawal redaction incl. the map layer.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {schemaDb} from './schema-test-db.mjs';
import {acceptCollectionFixture} from './accepted-collection-fixture.mjs';

let passed=0;
const ok=async(name,fn)=>{await fn();passed+=1;console.log(`PASS ${name}`);};
const db=await schemaDb();
const rows=async(q,p=[])=>(await db.query(q,p)).rows;
const one=async(q,p=[])=>(await rows(q,p))[0];
const ids=Object.fromEntries(
  ['super','ngo','pm','worker','auditor','otherNgo','otherPm','collector']
    .map((n,i)=>[n,`93000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`]));
async function as(name){
  await db.exec('RESET ROLE');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",
    [name?ids[name]:'']);
  await db.exec(`SET ROLE ${name?'authenticated':'anon'}`);
}
async function root(){
  await db.exec('RESET ROLE');
  await db.query("select set_config('request.jwt.claim.sub','',false)");
}
const call=async(name,args)=>(await one(
  `select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) result`,args)).result;
const deny=(fn,re)=>assert.rejects(fn,re);
const uid=(prefix,n)=>`${prefix}9300000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const cid=n=>uid('b',n), nid=n=>uid('d',n), fid=n=>uid('c',n);

try{
  for(const [name,id] of Object.entries(ids))
    await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3::jsonb)',
      [id,name+'@example.test',JSON.stringify({full_name:name})]);
  await db.query("update public.accounts set platform_role='super_admin' where id=$1",[ids.super]);
  await db.query("update public.accounts set platform_role='auditor' where id=$1",[ids.auditor]);
  await as('super');
  const org=await call('save_organization',[null,{name:'Redaction NGO',status:'active'}]);
  const otherOrg=await call('save_organization',[null,{name:'Other Redaction NGO',status:'active'}]);
  await call('set_membership',[org,ids.ngo,'ngo_admin','active']);
  await call('set_membership',[org,ids.pm,'member','active']);
  await call('set_membership',[otherOrg,ids.otherNgo,'ngo_admin','active']);
  await call('set_membership',[otherOrg,ids.otherPm,'member','active']);
  const geo=await call('save_geography',[null,null,'province','Redaction Province','R930','Fixture',true]);
  const template=await call('publish_survey_template',['Redaction Template',[{id:'need',label:'Need',type:'text',required:true}]]);
  const dates=await one("select ((now() at time zone 'UTC')::date-10)::text start,((now() at time zone 'UTC')::date+60)::text finish,((now() at time zone 'UTC')::date)::text today,((now() at time zone 'UTC')::date+7)::text desired");
  const project=await call('create_survey_project',[org,'Redaction Project',template,geo,100,dates.start,dates.finish,'Execute redaction checks','v1','Explain assistance coordination and obtain consent.']);
  const otherProject=await call('create_survey_project',[otherOrg,'Other Project',template,geo,100,dates.start,dates.finish,'Other org project','v1','Explain assistance coordination and obtain consent.']);

  await as('ngo');
  await call('assign_project_staff',[project,ids.pm,'project_manager',[],dates.start,dates.finish]);
  await as('otherNgo');
  await call('assign_project_staff',[otherProject,ids.otherPm,'project_manager',[],dates.start,dates.finish]);

  await root();
  await db.query("update public.volunteer_profiles set status='verified',geography_id=$1,details=jsonb_build_object('full_name','Delegated Worker') where user_id=$2",[geo,ids.worker]);
  await acceptCollectionFixture(db,project,ids.worker);
  await db.query('update public.survey_assignments set collection_geography_id=$3 where project_id=$1 and user_id=$2',[project,ids.worker,geo]);
  const household=(await one('insert into public.registry_households(project_id,label,geography_id,created_by) values($1,$2,$3,$4) returning id',[project,'Secret Household Label',geo,ids.collector])).id;
  const person=await one('insert into public.registry_persons(project_id,household_id,full_name,birth_date,created_by) values($1,$2,$3,$4,$5) returning *',[project,household,'Saira Secret','1988-08-08',ids.collector]);
  const response=await one("insert into public.survey_responses(project_id,person_id,collector_id,answers,consent,status,review_note,reviewed_by,reviewed_at,collection_geography_id) values($1,$2,$3,$4::jsonb,$5::jsonb,'approved',$6,$7,now(),$8) returning *",[project,person.id,ids.collector,JSON.stringify({need:'multiple'}),JSON.stringify({agreed:true,method:'verbal'}),'Approved redaction source',ids.ngo,geo]);

  await as('ngo');
  await call('create_beneficiary_need',[nid(1),response.id,'food','Secret need description text','high',dates.desired,'Approved food assessment']);
  await as('pm');
  await call('create_beneficiary_case',[cid(1),person.id,response.id,nid(1),'Secret case title','Secret case summary text','high',dates.desired,'Open redaction case']);
  await call('set_beneficiary_case_owner',[cid(1),ids.worker,'field_worker','Delegate follow-up to assigned worker',null,null]);
  await as('worker');
  await call('create_beneficiary_case_followup',[fid(1),cid(1),null,null,'field_visit',dates.today,'Visit beneficiary at home']);
  const followup=await one('select version from public.beneficiary_case_followups where id=$1',[fid(1)]).catch(()=>null);
  await root();
  const fu=await one('select version from public.beneficiary_case_followups where id=$1',[fid(1)]);
  await as('worker');
  await call('record_beneficiary_case_followup_location_versioned',
    [fid(1),31.5204,74.3587,12,'granted','Secret gate note',new Date().toISOString(),uid('e',1),fu.version]);

  await ok('direct sensitive column SELECT denied for every authenticated tier',async()=>{
    for(const who of ['pm','ngo','super','auditor','worker']){
      await as(who);
      await deny(()=>rows('select identity_snapshot from public.beneficiary_cases where id=$1',[cid(1)]),/permission denied/i);
      await deny(()=>rows('select summary from public.beneficiary_cases where id=$1',[cid(1)]),/permission denied/i);
      await deny(()=>rows('select birth_date from public.registry_persons where id=$1',[person.id]),/permission denied/i);
      await deny(()=>rows('select description from public.beneficiary_needs where id=$1',[nid(1)]),/permission denied/i);
      await deny(()=>rows('select identity_snapshot from public.assistance_entries limit 1'),/permission denied/i);
      await deny(()=>rows('select snapshot from public.beneficiary_case_revisions limit 1'),/permission denied/i);
      await deny(()=>rows('select purpose from public.data_access_requests limit 1'),/permission denied/i);
      await deny(()=>rows('select title from public.operational_tasks limit 1'),/permission denied/i);
    }
    await as(null);
    await deny(()=>rows('select id from public.beneficiary_cases where id=$1',[cid(1)]),/permission denied/i);
  });

  await ok('safe list columns remain for exact relationships; platform/auditor direct rows withheld',async()=>{
    await as('pm');
    assert.equal((await rows('select id,case_no,title,status from public.beneficiary_cases where id=$1',[cid(1)])).length,1);
    assert.equal((await rows('select id,full_name,registry_no from public.registry_persons where id=$1',[person.id])).length,1);
    await as('ngo');
    assert.equal((await rows('select id from public.beneficiary_cases where id=$1',[cid(1)])).length,1);
    await as('super');
    assert.equal((await rows('select id,case_no,status from public.beneficiary_cases where id=$1',[cid(1)])).length,0,'platform standing direct rows withheld');
    assert.equal((await rows('select id,full_name from public.registry_persons where id=$1',[person.id])).length,0);
    await as('auditor');
    assert.equal((await rows('select id from public.beneficiary_cases where id=$1',[cid(1)])).length,0);
    await as('otherPm');
    assert.equal((await rows('select id from public.beneficiary_cases where id=$1',[cid(1)])).length,0,'manager of another project sees no rows');
  });

  await ok('project manager and org admin get exact detail; exact read is audit-logged',async()=>{
    await root();
    const before=(await one("select count(*)::int c from public.audit_events where action='operations_sensitive_read' and detail->>'surface'='beneficiary_case_detail'")).c;
    await as('pm');
    const detail=await call('beneficiary_case_detail',[cid(1)]);
    assert.equal(detail.access_tier,'project_manager');
    assert.equal(detail.redacted,false);
    assert.equal(detail.person.full_name,'Saira Secret');
    assert.equal(detail.person.birth_date,'1988-08-08');
    assert.equal(detail.case.identity_snapshot.person.full_name,'Saira Secret');
    assert.equal(detail.needs[0].description,'Secret need description text');
    await as('ngo');
    const ngoDetail=await call('beneficiary_case_detail',[cid(1)]);
    assert.equal(ngoDetail.access_tier,'org_admin');
    assert.equal(ngoDetail.person.full_name,'Saira Secret');
    await root();
    const after=(await one("select count(*)::int c from public.audit_events where action='operations_sensitive_read' and detail->>'surface'='beneficiary_case_detail'")).c;
    assert.equal(after,before+2,'each exact detail read writes an audit row');
    const audit=await one("select detail from public.audit_events where action='operations_sensitive_read' order by id desc limit 1");
    assert.equal(audit.detail.case_id,cid(1));
    assert.equal(audit.detail.exact_identity_rows,1);
  });

  await ok('manager of another project is refused detail and sees empty queue',async()=>{
    await as('otherPm');
    await deny(()=>call('beneficiary_case_detail',[cid(1)]),/permission/i);
    const q=await call('beneficiary_case_queue',[org,project,null,null,100]).catch(e=>e);
    assert.ok(q instanceof Error,'other-project manager queue for foreign project refused');
    const own=await call('beneficiary_case_queue',[null,null,null,null,100]);
    assert.equal(own.rows.some(r=>r.id===cid(1)),false);
    await deny(()=>call('operations_person_detail',[person.id]),/not available/i);
    await deny(()=>call('operations_need_detail',[nid(1)]),/not available/i);
  });

  await ok('platform cross-org queue/detail carry no identity snapshot, name, DOB or free text',async()=>{
    await as('super');
    const q=await call('beneficiary_case_queue',[null,null,null,null,100]);
    const row=q.rows.find(r=>r.id===cid(1));
    assert.ok(row,'platform still sees operational metadata row');
    assert.equal(q.access_tier,'platform');
    assert.equal(q.redacted,true);
    assert.equal(row.beneficiary_name,null);
    assert.equal(row.title,null);
    assert.equal(row.summary,null);
    assert.equal(row.status,'open');
    const detail=await call('beneficiary_case_detail',[cid(1)]);
    assert.equal(detail.access_tier,'platform');
    assert.equal(detail.redacted,true);
    assert.equal(detail.person.full_name,null);
    assert.equal(detail.person.birth_date,null);
    assert.deepEqual(detail.case.identity_snapshot,{redacted:true});
    assert.equal(detail.case.summary,null);
    assert.equal(detail.needs[0].description,null);
    assert.ok(!JSON.stringify(detail).includes('Saira Secret'));
    assert.ok(!JSON.stringify(detail).includes('Secret case summary'));
    const personDetail=await call('operations_person_detail',[person.id]);
    assert.equal(personDetail.person.full_name,null);
    assert.equal(personDetail.household.label,null);
    assert.ok(!JSON.stringify(personDetail).includes('Secret Household'));
    const intake=await call('beneficiary_case_intake_options',[org,project,null]);
    assert.equal(intake.redacted,true);
    assert.ok(!JSON.stringify(intake.people).includes('Saira Secret'));
  });

  await ok('platform break-glass unlocks exact identity for the project and is audited with reason',async()=>{
    await as('super');
    await call('request_exact_gps_break_glass',[project,'Investigate redaction break-glass access',60]);
    const detail=await call('beneficiary_case_detail',[cid(1)]);
    assert.equal(detail.access_tier,'break_glass');
    assert.equal(detail.person.full_name,'Saira Secret');
    await root();
    const audit=await one("select detail from public.audit_events where action='operations_sensitive_read' and detail->>'tier'='break_glass' order by id desc limit 1");
    assert.match(audit.detail.break_glass_reason,/break-glass/);
    // Expire the session: standing platform access is redacted again.
    await db.query("update public.exact_gps_break_glass_sessions set created_at=now()-interval '2 hours',expires_at=now()-interval '1 minute' where user_id=$1",[ids.super]);
    await as('super');
    const after=await call('beneficiary_case_detail',[cid(1)]);
    assert.equal(after.access_tier,'platform');
    assert.equal(after.person.full_name,null);
  });

  await ok('auditor receives metadata only on queues and detail',async()=>{
    await as('auditor');
    const q=await call('beneficiary_case_queue',[null,null,null,null,100]);
    const row=q.rows.find(r=>r.id===cid(1));
    assert.ok(row);
    assert.equal(q.access_tier,'auditor');
    assert.equal(row.beneficiary_name,null);
    assert.equal(row.title,null);
    assert.equal(row.person_id,null);
    assert.equal(row.status,'open');
    const detail=await call('beneficiary_case_detail',[cid(1)]);
    assert.equal(detail.access_tier,'auditor');
    assert.equal(detail.person,null);
    assert.deepEqual(detail.case.identity_snapshot,{redacted:true});
    assert.equal(detail.counts.needs,1);
    assert.ok(!JSON.stringify(detail).includes('Saira'));
    const ledger=await call('assistance_ledger',[null,null,null,null,null,null,100]);
    assert.equal(ledger.access_tier,'auditor');
    const tasks=await call('operational_task_queue',['all',null,null,100]);
    for(const t of tasks.rows) assert.equal(t.title,null,'auditor task titles withheld');
  });

  await ok('assigned case owner gets needed identity; exact GPS only under D10a',async()=>{
    await as('worker');
    const detail=await call('my_delegated_case_detail',[cid(1)]);
    assert.equal(detail.access_tier,'case_owner');
    assert.equal(detail.person.full_name,'Saira Secret');
    const f=detail.followups.find(x=>x.id===fid(1));
    // Worker recorded this GPS: recorder keeps exact coordinates.
    assert.equal(Number(f.location_latitude),31.5204);
    assert.equal(f.gps_redacted,false);
    await root();
    const audit=await one("select count(*)::int c from public.audit_events where action='operations_sensitive_read' and detail->>'surface'='my_delegated_case_detail' and (detail->>'exact_gps_rows')::int>=1");
    assert.ok(audit.c>=1,'exact GPS read audit-logged');
  });

  await ok('case GPS redacted without D10a for a delegate who did not record it',async()=>{
    // Reassign recording attribution to the PM; worker is delegate
    // but neither recorder nor D10a holder.
    await root();
    await db.query('update public.beneficiary_case_followups set location_recorded_by=$1,version=version+1 where id=$2',[ids.pm,fid(1)]);
    await as('worker');
    const detail=await call('my_delegated_case_detail',[cid(1)]);
    const f=detail.followups.find(x=>x.id===fid(1));
    assert.equal(f.location_latitude,null);
    assert.equal(f.location_longitude,null);
    assert.equal(f.location_note,null);
    assert.equal(f.gps_redacted,true);
    assert.equal(detail.gps_redacted,true);
    const queue=await call('my_delegated_followup_queue',['all',project,100]);
    const qf=queue.rows.find(x=>x.id===fid(1));
    assert.equal(qf.location_latitude,null);
    assert.equal(qf.gps_redacted,true);
    // Project manager holds D10a exact access for own project (map).
    await as('pm');
    const map=await call('field_operations_map_page',[project,null,null,null,null,null,null,['case_follow_up'],false,null,null,150]);
    const mf=map.rows.find(r=>r.source_id===fid(1));
    assert.ok(mf,'follow-up map row present for PM');
    assert.equal(Number(mf.latitude),31.5204);
    assert.equal(mf.person_id,person.id,'map follow-up layer carries person link');
    // Platform standing: map row redacted without break-glass.
    await as('super');
    const platformMap=await call('field_operations_map_page',[project,null,null,null,null,null,null,['case_follow_up'],false,null,null,150]);
    const pf=platformMap.rows.find(r=>r.source_id===fid(1));
    if(pf) assert.equal(pf.latitude,null,'platform standing exact GPS withheld');
  });

  await ok('survey-consent withdrawal redacts case GPS for recorder, PM map and delegate',async()=>{
    await root();
    await db.query('update public.beneficiary_case_followups set location_recorded_by=$1,version=version+1 where id=$2',[ids.worker,fid(1)]);
    await db.query(`insert into public.consent_ledger(subject_type,subject_id,organization_id,purpose,event_type,consent_version,capture_channel,actor_id)
      values('beneficiary',$1,$2,'survey_participation','withdrawn','v1','web',$3)`,[person.id,org,ids.ngo]);
    await as('worker');
    const detail=await call('my_delegated_case_detail',[cid(1)]);
    const f=detail.followups.find(x=>x.id===fid(1));
    assert.equal(f.location_latitude,null,'withdrawal redacts even for recorder');
    assert.equal(f.gps_redacted,true);
    await as('pm');
    const map=await call('field_operations_map_page',[project,null,null,null,null,null,null,['case_follow_up'],false,null,null,150]);
    const mf=map.rows.find(r=>r.source_id===fid(1));
    assert.ok(mf);
    assert.equal(mf.latitude,null,'withdrawal redacts map case GPS');
    assert.equal(mf.gps_redacted,true);
    assert.ok(map.case_gps_withdrawal_redacted_rows>=1);
  });

  await ok('needs/assistance/registry pages tier-redact and audit exact reads',async()=>{
    await as('pm');
    const needs=await call('operations_needs_page',[project,null,null,null,false,0]);
    assert.equal(needs.redacted,false);
    assert.equal(needs.rows[0].description,'Secret need description text');
    assert.equal(needs.rows[0].beneficiary_name,'Saira Secret');
    await as('super');
    const platformNeeds=await call('operations_needs_page',[project,null,null,null,false,0]);
    assert.equal(platformNeeds.redacted,true);
    assert.equal(platformNeeds.rows[0].description,null);
    assert.equal(platformNeeds.rows[0].beneficiary_name,null);
    assert.deepEqual(platformNeeds.rows[0].identity_snapshot,{redacted:true});
    const registry=await call('operations_registry_page',[project,'',0]);
    assert.equal(registry.rows[0].full_name,null);
    assert.equal(registry.rows[0].birth_date,null);
    await as('auditor');
    const auditorNeeds=await call('operations_needs_page',[project,null,null,null,false,0]);
    assert.equal(auditorNeeds.access_tier,'auditor');
    assert.equal(auditorNeeds.rows[0].description,null);
  });

  await ok('frontend is off select("*")/direct sensitive reads for in-scope surfaces',async()=>{
    const files=[
      'src/features/assistance/AssistancePanel.tsx',
      'src/features/needs/NeedsPanel.tsx',
      'src/features/needs/NeedDetail.tsx',
      'src/features/registry/RegistryOperations.tsx',
      'src/features/sharing/DataSharingWorkspace.tsx',
      'src/features/surveys/SurveyProjectDetail.tsx',
      'src/features/operations/FieldLanceStaffDashboard.tsx',
      'src/features/organizations/OrganizationDashboard.tsx',
    ];
    for(const file of files){
      const src=readFileSync(file,'utf8');
      for(const table of ['beneficiary_cases','beneficiary_needs','assistance_entries','registry_persons','registry_households','data_access_requests','data_access_grants'])
        assert.doesNotMatch(src,new RegExp(`from\\("${table}"\\)\\s*\\.select\\("\\*"\\)`),`${file} ${table}`);
    }
    const panel=readFileSync('src/features/assistance/AssistancePanel.tsx','utf8');
    assert.match(panel,/operations_assistance_page/);
    assert.match(panel,/OPERATIONS_REDACTION_PENDING_NOTICE/);
    const delegated=readFileSync('src/features/cases/DelegatedCasesWorkspace.tsx','utf8');
    assert.match(delegated,/gps_redacted/);
    const cases=readFileSync('src/features/cases/BeneficiaryCasesWorkspace.tsx','utf8');
    assert.match(cases,/Tier-redacted operations view/);
  });

  console.log(`\n${passed} operations-redaction 00930 scenarios PASS`);
}finally{await db.close()}
