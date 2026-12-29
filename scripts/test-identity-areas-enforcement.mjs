// Identity + operating-areas enforcement regression (migration 00860).
// Negative paths: duplicate name/registration refused (submit, approval,
// staff create), rename without review refused then pending->approved,
// ngo_manager direct-create/status-flip refused, out-of-area project
// refused, district org cannot run whole-division project. Positive paths:
// whole-country project with district focal/collection areas, whole-province
// org covers district project, legacy violations flagged not broken.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {schemaDb} from './schema-test-db.mjs';

let passed=0;
const ok=async(name,fn)=>{await fn();passed+=1;console.log(`PASS ${name}`);};
const db=await schemaDb();
const ids=Object.fromEntries(['super','manager','ngo','member','applicant','applicant2','worker'].map((n,i)=>[n,`b8600000-0000-4000-8000-${String(i+1).padStart(12,'0')}`]));
const rows=async(q,p=[])=>(await db.query(q,p)).rows;
const one=async(q,p=[])=>(await rows(q,p))[0];
async function as(name){await db.exec('RESET ROLE');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[name?ids[name]:'']);await db.exec(`SET ROLE ${name?'authenticated':'anon'}`)}
async function root(){await db.exec('RESET ROLE');await db.query("select set_config('request.jwt.claim.sub','',false)");}
async function call(name,args=[]){return (await rows(`select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) result`,args))[0].result}

for(const [name,id] of Object.entries(ids))await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3::jsonb)',[id,`${name}@example.test`,JSON.stringify({full_name:name})]);
await db.query("update public.accounts set platform_role='super_admin' where id=$1",[ids.super]);
await db.query("update public.accounts set platform_role='ngo_manager' where id=$1",[ids.manager]);
await as('super');
// Geography: Sindh > Mirpur Khas Division > Umerkot District > taluka; Punjab > Lahore Division > Lahore District.
const sindh=await call('save_geography',[null,null,'province','Sindh','T860-SND','Fixture',true]);
const mpk=await call('save_geography',[null,sindh,'division','Mirpur Khas','T860-MPK','Fixture',true]);
const umerkot=await call('save_geography',[null,mpk,'district','Umerkot','T860-UMK','Fixture',true]);
const taluka=await call('save_geography',[null,umerkot,'taluka','Umerkot Taluka','T860-UMT','Fixture',true]);
const punjab=await call('save_geography',[null,null,'province','Punjab','T860-PUN','Fixture',true]);
const lahoreDiv=await call('save_geography',[null,punjab,'division','Lahore Division','T860-LHD','Fixture',true]);
const lahore=await call('save_geography',[null,lahoreDiv,'district','Lahore','T860-LHR','Fixture',true]);
const country=(await one("select id from public.geographies where code='PKREF-PK' and kind='country'")).id;
const template=await call('publish_survey_template',['Enforcement Template',[{id:'q',label:'Question',type:'text',required:true}]]);
const dates=(await one("select ((now() at time zone 'UTC')::date-1)::text start,((now() at time zone 'UTC')::date+60)::text finish"));
const projectArgs=(org,geo,title)=>[org,title,template,geo,20,dates.start,dates.finish,'Enforcement purpose text','v1','Explain and obtain consent.'];

await ok('whole-country ancestry: geo_contains/profile_in_area reach provinces and districts',async()=>{
  await root();
  const r=await one('select app_private.geo_contains($1,$2) country_district,app_private.geo_contains($1,$3) country_province,app_private.geo_contains($4,$2) province_district,app_private.geo_contains($5,$2) other_province_district,app_private.geo_contains($2,$4) district_province',[country,umerkot,sindh,sindh,punjab]);
  assert.deepEqual([r.country_district,r.country_province,r.province_district,r.other_province_district,r.district_province],[true,true,true,false,false]);
  await db.query("update public.volunteer_profiles set status='verified',geography_id=$1 where user_id=$2",[taluka,ids.worker]);
  const p=await one('select app_private.profile_in_area($1,$2) in_country,app_private.profile_in_area($1,$3) in_sindh,app_private.profile_in_area($1,$4) in_punjab',[ids.worker,country,sindh,punjab]);
  assert.deepEqual([p.in_country,p.in_sindh,p.in_punjab],[true,true,false]);
  await as('super');
});

let sindhOrg,districtOrg,countryOrg;
await ok('staff create duplicate name/registration refused (normalized)',async()=>{
  sindhOrg=await call('save_organization',[null,{name:'Sindh Relief Foundation',registration_number:'SRF-2026-01',status:'active'}]);
  await assert.rejects(()=>call('save_organization',[null,{name:'  sindh   relief foundation ',registration_number:'OTHER-1',status:'active'}]),/already exists.*name|name.*already exists/i);
  await assert.rejects(()=>call('save_organization',[null,{name:'Different Name NGO',registration_number:'srf 2026/01',status:'active'}]),/registration number already exists/i);
  const conflicts=await call('organization_identity_conflicts',['Sindh Relief Foundation','SRF202601',null]);
  assert.deepEqual([conflicts.name_conflict,conflicts.registration_conflict],[true,true]);
  const self=await call('organization_identity_conflicts',['Sindh Relief Foundation','SRF-2026-01',sindhOrg]);
  assert.deepEqual([self.name_conflict,self.registration_conflict],[false,false]);
});

await ok('ngo_manager direct-create and status flip refused; contact edit allowed',async()=>{
  await as('manager');
  await assert.rejects(()=>call('save_organization',[null,{name:'Manager Made NGO',status:'active'}]),/cannot be created directly.*application/i);
  const cur=await one('select id,name,registration_number,status,settings_version from public.organizations where id=$1',[sindhOrg]);
  await assert.rejects(()=>call('save_organization',[sindhOrg,{name:cur.name,registration_number:cur.registration_number,status:'suspended'}]),/status cannot be changed by an NGO manager/i);
  await assert.rejects(()=>call('save_organization',[sindhOrg,{name:'Renamed By Manager',registration_number:cur.registration_number,status:'active'}]),/identity change request/i);
  await call('save_organization',[sindhOrg,{name:cur.name,registration_number:cur.registration_number,contact_person:'Manager Contact',status:'active'}]);
  await as('super');
});

await ok('whole-province org covers district project; out-of-area project refused',async()=>{
  await call('set_membership',[sindhOrg,ids.ngo,'ngo_admin','active']);
  await call('set_membership',[sindhOrg,ids.member,'member','active']);
  let v=(await one('select operations_version v from public.organizations where id=$1',[sindhOrg])).v;
  await call('save_ngo_operations',[sindhOrg,[sindh],['Relief'],v]);
  const project=await call('create_survey_project',projectArgs(sindhOrg,umerkot,'Sindh District Project'));
  assert(project);
  await assert.rejects(()=>call('create_survey_project',projectArgs(sindhOrg,lahore,'Lahore Project By Sindh Org')),/outside this organization's declared operating areas/i);
  await assert.rejects(()=>call('create_survey_project',projectArgs(sindhOrg,country,'Whole Country Project By Sindh Org')),/outside this organization's declared operating areas/i);
  // Draft save enforces too; in-area draft publishes.
  await as('ngo');
  const draftId=crypto.randomUUID();
  await assert.rejects(()=>call('save_organization_project_draft',[draftId,sindhOrg,'Out Draft',template,lahore,10,dates.start,dates.finish,'Draft purpose text','v1','Explain and obtain consent.',0]),/outside this organization's declared operating areas/i);
  const dv=await call('save_organization_project_draft',[draftId,sindhOrg,'In Draft',template,taluka,10,dates.start,dates.finish,'Draft purpose text','v1','Explain and obtain consent.',0]);
  assert(await call('publish_organization_project_draft',[draftId,dv]));
  await as('super');
});

await ok('district org cannot run whole-division project; areas cannot be cleared to bypass',async()=>{
  districtOrg=await call('save_organization',[null,{name:'Umerkot Local NGO',registration_number:'ULN-1',status:'active'}]);
  const v=(await one('select operations_version v from public.organizations where id=$1',[districtOrg])).v;
  await call('save_ngo_operations',[districtOrg,[umerkot],['Relief'],v]);
  assert(await call('create_survey_project',projectArgs(districtOrg,taluka,'Taluka Project')));
  await assert.rejects(()=>call('create_survey_project',projectArgs(districtOrg,mpk,'Whole Division Project')),/outside this organization's declared operating areas/i);
  const v2=(await one('select operations_version v from public.organizations where id=$1',[districtOrg])).v;
  await assert.rejects(()=>call('save_ngo_operations',[districtOrg,[],['Relief'],v2]),/cannot be cleared once declared/i);
});

await ok('whole-country org: country project with district focal area allowed',async()=>{
  countryOrg=await call('save_organization',[null,{name:'Pakistan Wide NGO',registration_number:'PWN-1',status:'active'}]);
  await call('set_membership',[countryOrg,ids.ngo,'ngo_admin','active']);
  await call('set_membership',[countryOrg,ids.member,'member','active']);
  const v=(await one('select operations_version v from public.organizations where id=$1',[countryOrg])).v;
  await call('save_ngo_operations',[countryOrg,[country],['Relief'],v]);
  const project=await call('create_survey_project',projectArgs(countryOrg,country,'Whole Country Project'));
  const focal=await call('assign_project_staff',[project,ids.member,'area_focal_person',[umerkot,lahore],dates.start,dates.finish]);
  assert(focal);
});

await ok('focal/collection area outside operating areas refused on legacy out-of-area project; legacy flagged',async()=>{
  // Legacy project inserted directly (pre-enforcement row) outside Sindh org areas.
  await root();
  const legacy=(await one(`insert into public.survey_projects(organization_id,title,template_id,geography_id,target,start_date,end_date,purpose,consent_version,consent_notice,created_by) values($1,'Legacy Lahore Project',$2,$3,10,$4,$5,'Legacy purpose text','v1','Explain and obtain consent.',$6) returning id`,[sindhOrg,template,lahore,dates.start,dates.finish,ids.super])).id;
  await as('super');
  await assert.rejects(()=>call('assign_project_staff',[legacy,ids.member,'area_focal_person',[lahore],dates.start,dates.finish]),/Focal area is outside/i);
  await assert.rejects(()=>call('set_survey_assignment_scope',[legacy,ids.worker,lahore,true]),/Collection area is outside/i);
  const compliance=await call('organization_area_compliance',[sindhOrg]);
  assert.equal(compliance.no_declared_operating_areas,false);
  assert(compliance.projects_outside_operating_areas.some(p=>p.project_id===legacy));
  // Legacy row still exists untouched.
  assert.equal((await one('select count(*)::int c from public.survey_projects where id=$1',[legacy])).c,1);
});

await ok('rename without review refused; identity request pending then approved applies + audits',async()=>{
  await as('ngo');
  let org=await one('select id,name,registration_number,status,settings_version from public.organizations where id=$1',[sindhOrg]);
  await assert.rejects(()=>call('save_organization_settings',[sindhOrg,{name:'Sindh Relief Renamed',registration_number:org.registration_number},org.settings_version]),/cannot be changed directly after approval/i);
  // Contact-only save with current identity still works.
  await call('save_organization_settings',[sindhOrg,{name:org.name,registration_number:org.registration_number,contact_person:'New Contact'},org.settings_version]);
  const req=await call('request_organization_identity_change',[sindhOrg,'Sindh Relief Renamed',org.registration_number,'Registered name corrected with registrar']);
  org=await one('select id,name,registration_number,status,settings_version from public.organizations where id=$1',[sindhOrg]);
  assert.equal(org.name,'Sindh Relief Foundation'); // not applied yet
  await assert.rejects(()=>call('request_organization_identity_change',[sindhOrg,'Another Name',org.registration_number,'Second pending request reason']),/already pending/i);
  // Requester/member cannot self-review; manager (platform) can.
  await assert.rejects(()=>call('review_organization_identity_change',[req,'approved','Looks correct to me',1]),/permission|own/i);
  await as('manager');
  await call('review_organization_identity_change',[req,'approved','Registrar evidence verified',1]);
  org=await one('select id,name,registration_number,status,settings_version from public.organizations where id=$1',[sindhOrg]);
  assert.equal(org.name,'Sindh Relief Renamed');
  const audit=await rows("select action from public.audit_events where organization_id=$1 and action like 'organization_identity_change%' order by id",[sindhOrg]);
  assert.deepEqual(audit.map(r=>r.action),['organization_identity_change_requested','organization_identity_change_reviewed']);
  await as('super');
});

const appData=(name,reg)=>({organization_name:name,registration_number:reg,legal_type:'Society',representative_name:'Applicant Person',representative_title:'Director',email:'app@example.test',phone:'03001234567',address:'Main Road, Umerkot, Pakistan',website:''});
async function makeApplication(actor,name,reg){
  await as(actor);
  const app=await call('save_partner_ngo_application',[null,appData(name,reg),[umerkot],['Education'],0]);
  const doc=await call('begin_partner_ngo_document_upload',[app,'registration.pdf','application/pdf',120,'registration_proof','a'.repeat(64)]);
  await root();
  await db.query("insert into storage.objects(bucket_id,name,metadata) values('poem-ngo-applications',$1,$2)",[doc.object_path,{size:doc.byte_size,mimetype:doc.mime_type}]);
  await as(actor);
  await call('finish_partner_ngo_document_upload',[doc.id]);
  return {app,doc};
}

await ok('application submit duplicate name/registration refused',async()=>{
  const {app}=await makeApplication('applicant','Sindh Relief Renamed','NEW-REG-9');
  const row=await one('select version from public.partner_ngo_applications where id=$1',[app]);
  await assert.rejects(()=>call('submit_partner_ngo_application',[app,row.version]),/already exists/i);
  const second=await makeApplication('applicant2','Fresh Identity NGO','SRF-2026-01');
  const row2=await one('select version from public.partner_ngo_applications where id=$1',[second.app]);
  await assert.rejects(()=>call('submit_partner_ngo_application',[second.app,row2.version]),/registration number already exists/i);
});

await ok('approval refuses duplicate created after submit; clean application approves',async()=>{
  // applicant2 edits to a fresh identity and submits cleanly.
  await as('applicant2');
  let row=await one('select * from public.partner_ngo_applications where applicant_user_id=$1',[ids.applicant2]);
  await call('save_partner_ngo_application',[row.id,appData('Fresh Identity NGO','FIN-2026-01'),[umerkot],['Education'],row.version]);
  row=await one('select * from public.partner_ngo_applications where id=$1',[row.id]);
  await call('submit_partner_ngo_application',[row.id,row.version]);
  const appId=row.id;
  // A matching org appears after submit (staff-created by admin).
  await as('super');
  await call('save_organization',[null,{name:'Fresh Identity NGO',registration_number:'OTHER-77',status:'active'}]);
  await as('manager');
  const quarantined=await one('select * from public.partner_ngo_application_documents where application_id=$1',[appId]);
  await call('release_partner_ngo_document_from_quarantine',[quarantined.id,'Evidence inspected and released.']);
  const doc=await one('select * from public.partner_ngo_application_documents where application_id=$1',[appId]);
  await call('review_partner_ngo_document',[doc.id,'accepted','Evidence accepted.',doc.version]);
  row=await one('select version from public.partner_ngo_applications where id=$1',[appId]);
  await assert.rejects(()=>call('review_partner_ngo_application',[appId,'approved','Approving now.',row.version]),/already exists/i);
  // Remove the blocker (inactive) and approval succeeds.
  await as('super');
  const blocker=await one("select id,name,registration_number,status from public.organizations where name='Fresh Identity NGO'");
  await call('save_organization',[blocker.id,{name:blocker.name,registration_number:blocker.registration_number,status:'inactive'}]);
  await as('manager');
  row=await one('select version from public.partner_ngo_applications where id=$1',[appId]);
  const orgId=await call('review_partner_ngo_application',[appId,'approved','Identity verified and unique.',row.version]);
  assert(orgId);
  assert.equal((await one('select count(*)::int c from public.organization_areas where organization_id=$1',[orgId])).c,1);
});

await ok('docs and migration pins mention 00860 enforcement',async()=>{
  const mig=readFileSync('supabase/migrations/20261013000860_identity_operating_areas_enforcement.sql','utf8');
  assert.match(mig,/assert_geography_within_org_areas/);
  assert.match(mig,/organization_identity_change_requests/);
  const doc=readFileSync('docs/OPERATING-AREAS.md','utf8');
  assert.match(doc,/00860/);
  const idoc=readFileSync('docs/ORGANIZATION-IDENTITY.md','utf8');
  assert.match(idoc,/re-verification/i);
});

console.log(`identity+areas enforcement: ${passed} scenarios passed`);
await db.close();
