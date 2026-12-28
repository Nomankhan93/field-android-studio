// H1+H2 (00820): survey capture quarantine + consent ledger wiring.
import { acceptCollectionFixture } from './accepted-collection-fixture.mjs';
import assert from 'node:assert/strict';
import { schemaDb } from './schema-test-db.mjs';
const db = await schemaDb(); let passed = 0;
const ids = Object.fromEntries(['super','manager','ngo','otherngo','a','b','random'].map((n,i)=>[n,`60000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`]));
const rows = async (q,p=[]) => (await db.query(q,p)).rows;
async function as(n){ await db.exec('RESET ROLE'); await db.query("select set_config('request.jwt.claim.sub',$1,false)",[ids[n]||'']); await db.exec('SET ROLE '+(n?'authenticated':'anon')); }
async function root(){ await db.exec('RESET ROLE'); await db.query("select set_config('request.jwt.claim.sub','',false)"); }
async function call(n,a){ if(n==='save_survey_response') a=[...a,crypto.randomUUID()]; return (await rows(`select public.${n}(${a.map((_,i)=>'$'+(i+1)).join(',')}) result`,a))[0].result; }
const deny = (f,re=/required|permission|unavailable|not found|quarantined/i)=>assert.rejects(f,re);
async function ok(n,f){ await f(); passed++; console.log('PASS '+n); }
const HASH='a'.repeat(64), WRONG='b'.repeat(64);
try {
  for (const [name,id] of Object.entries(ids)) await db.query('insert into auth.users(id,email) values($1,$2)',[id,name+'@example.test']);
  await db.query("update public.accounts set platform_role='super_admin' where id=$1",[ids.super]);
  await as('super'); await call('set_account_access',[ids.manager,'survey_manager','active']);
  const org = await call('save_organization',[null,{name:'H1H2 NGO',status:'active'}]);
  const other = await call('save_organization',[null,{name:'Other NGO',status:'active'}]);
  await call('set_membership',[org,ids.ngo,'ngo_admin','active']);
  await call('set_membership',[other,ids.otherngo,'ngo_admin','active']);
  const geo = await call('save_geography',[null,null,'province','Test Province','H12','Synthetic fixture',true]);
  await root(); await db.query("update public.volunteer_profiles set status='verified' where user_id in ($1,$2)",[ids.a,ids.b]);
  await as('a'); /* 00910: permanent sharing retired; relationship via application/assignment */
  await as('b'); /* 00910: permanent sharing retired; relationship via application/assignment */
  await as('manager');
  const q=(id,type,extra={})=>({id,label:id,type,required:false,...extra});
  await call('publish_survey_template',['H1H2 capture',[q('photo','photo'),q('document','document'),q('note','text')]]);
  const template=(await rows('select id from public.survey_templates'))[0].id;
  const dates=(await rows("select (current_date-1)::text start,(current_date+3)::text end"))[0];
  const project=await call('create_survey_project',[org,'H1H2 pilot',template,geo,100,dates.start,dates.end,'Assess needs','h1h2-consent-v1','Explain collection, guardian consent and private evidence storage.']);
  await acceptCollectionFixture(db,project,ids.a); await call('set_survey_assignment',[project,ids.a,true]);
  await acceptCollectionFixture(db,project,ids.b); await call('set_survey_assignment',[project,ids.b,true]);
  const consent={agreed:true,method:'verbal',representative:'Guardian Test',relationship:'Mother',governance_version:0,capture_authority:'representative'};
  const save=(answers={},submit=true,cons=consent)=>call('save_survey_response',[null,project,null,null,'Adult Respondent','1990-01-01','Test household',answers,cons,submit,0]);

  // ---- H2: consent ledger on save, suppression, withdrawal, re-grant
  await as('a');
  const resp1 = await save({note:'first'},false);
  await ok('H2 save writes beneficiary grant to consent ledger', async () => {
    const person=(await rows('select person_id from public.survey_responses where id=$1',[resp1]))[0].person_id;
    const led=await rows("select purpose,event_type,consent_version,capture_channel,related_record_id from public.consent_ledger where subject_type='beneficiary' and subject_id=$1",[person]);
    assert.equal(led.length,1);
    assert.equal(led[0].purpose,'survey_participation');
    assert.equal(led[0].event_type,'granted');
    assert.equal(led[0].consent_version,'h1h2-consent-v1');
    assert.equal(led[0].capture_channel,'survey_form');
    assert.equal(led[0].related_record_id,resp1);
    // detail jsonb is no longer directly selectable (00840 column revoke).
  });
  await ok('H2 draft edit does not duplicate grant', async () => {
    const r=(await rows('select version,person_id from public.survey_responses where id=$1',[resp1]))[0];
    await call('save_survey_response',[resp1,project,null,null,null,null,null,{note:'edited'},consent,false,r.version]);
    const led=await rows("select id from public.consent_ledger where subject_id=$1 and event_type='granted'",[r.person_id]);
    assert.equal(led.length,1);
  });
  await ok('H2 random active user cannot forge beneficiary consent or withdraw', async () => {
    await as('random');
    const person=(await rows('select person_id from public.survey_responses where id=$1',[resp1]).catch(()=>[]));
    await assert.rejects(db.query(`insert into public.consent_ledger(subject_type,subject_id,organization_id,purpose,event_type,consent_version,capture_channel,actor_id)
      values('beneficiary',gen_random_uuid(),$1,'survey_participation','granted','x','survey_form',$2)`,[org,ids.random]),/row-level security/);
    await deny(()=>call('withdraw_survey_consent',[resp1,'forged']),/permission/);
    await as('a');
  });
  await ok('H2 collector records withdrawal; idempotent; response retained', async () => {
    const w=await call('withdraw_survey_consent',[resp1,'Subject withdrew by phone']);
    assert.equal(w.withdrawn,true); assert.equal(w.already_withdrawn,false);
    const w2=await call('withdraw_survey_consent',[resp1,null]);
    assert.equal(w2.already_withdrawn,true);
    const person=(await rows('select person_id,status from public.survey_responses where id=$1',[resp1]))[0];
    assert.ok(person.person_id);
    const led=await rows("select event_type from public.consent_ledger where subject_id=$1 order by id",[person.person_id]);
    assert.deepEqual(led.map(r=>r.event_type),['granted','withdrawn']);
  });
  await ok('H2 save after withdrawal is recorded re-consent only with a fresh capture stamp (00940)', async () => {
    // Legacy/missing stamp (stale queued form) must not resurrect.
    let r=(await rows('select version,person_id from public.survey_responses where id=$1',[resp1]))[0];
    await call('save_survey_response',[resp1,project,null,null,null,null,null,{note:'stale queued'},consent,false,r.version]);
    let led0=await rows("select event_type from public.consent_ledger where subject_id=$1 order by id",[r.person_id]);
    assert.deepEqual(led0.map(x=>x.event_type),['granted','withdrawn']);
    r=(await rows('select version,person_id from public.survey_responses where id=$1',[resp1]))[0];
    await call('save_survey_response',[resp1,project,null,null,null,null,null,{note:'reconsented'},{...consent,consent_captured_at:new Date().toISOString()},true,r.version]);
    const led=await rows("select event_type from public.consent_ledger where subject_id=$1 order by id",[r.person_id]);
    assert.deepEqual(led.map(x=>x.event_type),['granted','withdrawn','granted']);
  });

  // ---- H1: quarantine lifecycle
  const fileId=crypto.randomUUID();
  await ok('H1 offline reserve pins hash and quarantines; replay idempotent', async () => {
    assert.equal(await call('reserve_offline_capture_file',[fileId,project,'photo','evidence.jpg','image/jpeg',10,consent,HASH]),fileId);
    assert.equal(await call('reserve_offline_capture_file',[fileId,project,'photo','evidence.jpg','image/jpeg',10,consent,HASH]),fileId);
    const f=(await rows('select scan_status,sha256_hash from public.survey_capture_files where id=$1',[fileId]))[0];
    assert.equal(f.scan_status,'pending'); assert.equal(f.sha256_hash,HASH);
    await deny(()=>call('reserve_offline_capture_file',[fileId,project,'photo','evidence.jpg','image/jpeg',10,consent,WRONG]),/different content/);
    await deny(()=>call('reserve_offline_capture_file',[crypto.randomUUID(),project,'photo','e.jpg','image/jpeg',10,consent,'not-a-hash']),/sha256/);
  });
  await root();
  await db.query("insert into storage.objects(bucket_id,name,metadata) values('survey-capture',$1,$2)",[fileId,{size:10,mimetype:'image/jpeg'}]);
  await as('a');
  const resp2 = await save({photo:fileId});
  await ok('H1 quarantined evidence saves but view/storage blocked for collector and reviewer', async () => {
    assert.ok(resp2);
    await deny(()=>call('authorize_survey_capture_view',[fileId]),/quarantined/);
    assert.equal((await rows("select * from storage.objects where bucket_id='survey-capture' and name=$1",[fileId])).length,0);
    await as('ngo');
    await deny(()=>call('authorize_survey_capture_view',[fileId]),/quarantined/);
    assert.equal((await rows("select * from storage.objects where bucket_id='survey-capture' and name=$1",[fileId])).length,0);
    await as('a');
  });
  await ok('H1 approval blocked while quarantined; correction allowed', async () => {
    const r=(await rows('select version from public.survey_responses where id=$1',[resp2]))[0];
    await as('ngo');
    await deny(()=>call('review_survey_response',[resp2,'approved','Looks complete',r.version]),/quarantined/);
    await call('review_survey_response',[resp2,'correction_required','Evidence pending release',r.version]);
    await as('a');
  });
  await ok('H1 collector cannot self-release; other NGO cannot release; reason required', async () => {
    await deny(()=>call('release_survey_capture_from_quarantine',[fileId,'I took this photo myself']),/permission|own/);
    await as('otherngo');
    await deny(()=>call('release_survey_capture_from_quarantine',[fileId,'Releasing for another org']),/permission/);
    await as('ngo');
    await deny(()=>call('release_survey_capture_from_quarantine',[fileId,'ok']),/reason/);
    await as('a');
  });
  await ok('H1 hash mismatch flags and blocks; matching verified hash releases', async () => {
    await as('a');
    await call('finalize_survey_capture_file',[fileId,HASH,'image/jpeg']);
    await as('ngo');
    const bad=await call('release_survey_capture_from_quarantine',[fileId,'Verified bytes against pin',WRONG]);
    assert.equal(bad.released,false); assert.equal(bad.hash_mismatch,true);
    const bare=await call('release_survey_capture_from_quarantine',[fileId,'Release without hash check']);
    assert.equal(bare.released,false);
    const good=await call('release_survey_capture_from_quarantine',[fileId,'Verified bytes against pin',HASH]);
    assert.equal(good.released,true); assert.equal(good.scan_status,'manual_release');
    assert.equal(await call('authorize_survey_capture_view',[fileId]),fileId);
    await as('a');
    assert.equal(await call('authorize_survey_capture_view',[fileId]),fileId);
  });
  await ok('H1 scan result is service-role only; pass releases, wrong-hash pass fails', async () => {
    const f2=crypto.randomUUID(), f3=crypto.randomUUID();
    await call('reserve_offline_capture_file',[f2,project,'document','doc.pdf','application/pdf',10,consent,HASH]);
    await call('reserve_offline_capture_file',[f3,project,'document','doc2.pdf','application/pdf',10,consent,HASH]);
    await root();
    await db.query("insert into storage.objects(bucket_id,name,metadata) values('survey-capture',$1,$2),('survey-capture',$3,$2)",[f2,{size:10,mimetype:'application/pdf'},f3]);
    await as('a');
    await call('finalize_survey_capture_file',[f2,HASH,'application/pdf']);
    await call('finalize_survey_capture_file',[f3,HASH,'application/pdf']);
    await deny(()=>call('record_survey_capture_scan_result',[f2,'pass','scanner-x',HASH]),/permission/);
    await db.exec('RESET ROLE'); await db.query("select set_config('request.jwt.claim.sub','',false)"); await db.exec('SET ROLE service_role');
    const pass=await call('record_survey_capture_scan_result',[f2,'pass','scanner-x',HASH]);
    assert.equal(pass.scan_status,'pass');
    const wrong=await call('record_survey_capture_scan_result',[f3,'pass','scanner-x',WRONG]);
    assert.equal(wrong.scan_status,'fail'); assert.equal(wrong.hash_mismatch,true);
    await as('a');
  });
  await ok('H1 legacy capture grandfathered labelled legacy_unscanned and viewable', async () => {
    const legacy=crypto.randomUUID();
    await root();
    const geoId=(await rows('select collection_geography_id from public.survey_capture_files where id=$1',[fileId]))[0].collection_geography_id;
    await db.query(`insert into public.survey_capture_files(id,project_id,collector_id,question_id,object_name,filename,mime_type,size_bytes,consent,collection_geography_id)
      values($1,$2,$3,'photo',$5,'old.jpg','image/jpeg',10,'{}'::jsonb,$4)`,[legacy,project,ids.a,geoId,legacy]);
    await db.query("update public.survey_capture_files set content_state='legacy' where id=$1",[legacy]);
    await db.query("insert into storage.objects(bucket_id,name,metadata) values('survey-capture',$1,$2)",[legacy,{size:10,mimetype:'image/jpeg'}]);
    const f=(await rows('select scan_status from public.survey_capture_files where id=$1',[legacy]))[0];
    assert.equal(f.scan_status,'legacy_unscanned');
    await as('a');
    assert.equal(await call('authorize_survey_capture_view',[legacy]),legacy);
  });
  await ok('H1 quarantine events append-only and audited', async () => {
    await root();
    const ev=await rows('select event_type from public.survey_capture_quarantine_events where capture_id=$1 order by id',[fileId]);
    assert.deepEqual(ev.map(e=>e.event_type),['quarantined','finalized','hash_mismatch','manual_release']);
    await assert.rejects(db.query('update public.survey_capture_quarantine_events set reason=$1',['x']),/append-only/);
    assert.ok((await rows("select id from public.audit_events where action='survey_capture_quarantine_manual_release'")).length>=1);
    assert.ok((await rows("select id from public.audit_events where action='survey_consent_withdrawn'")).length>=1);
  });
  console.log(`${passed} survey H1/H2 scenarios passed`);
} finally { await db.close(); }
