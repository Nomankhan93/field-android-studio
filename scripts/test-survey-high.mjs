// Surveys HIGH packages 1+2 (00840): response-read redaction (H-1) and
// content-bound quarantine (H-2). Negative tests first-class.
import { acceptCollectionFixture } from './accepted-collection-fixture.mjs';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { schemaDb } from './schema-test-db.mjs';
const db = await schemaDb(); let passed = 0;
const names = ['super','manager','ngo','otherngo','pm','pm2','focal','focal2','a','b'];
const ids = Object.fromEntries(names.map((n,i)=>[n,`84000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`]));
const rows = async (q,p=[]) => (await db.query(q,p)).rows;
async function as(n){ await db.exec('RESET ROLE'); await db.query("select set_config('request.jwt.claim.sub',$1,false)",[ids[n]||'']); await db.exec('SET ROLE '+(n?'authenticated':'anon')); }
async function root(){ await db.exec('RESET ROLE'); await db.query("select set_config('request.jwt.claim.sub','',false)"); }
async function call(n,a){ if(n==='save_survey_response') a=[...a,crypto.randomUUID()]; return (await rows(`select public.${n}(${a.map((_,i)=>'$'+(i+1)).join(',')}) result`,a))[0].result; }
const deny = (f,re)=>assert.rejects(f,re);
async function ok(n,f){ await f(); passed++; console.log('PASS '+n); }
const HASH='a'.repeat(64), WRONG='b'.repeat(64);
const auditCount=async(actor,surface)=>{ await root(); const n=(await rows('select count(*)::int n from public.exact_gps_read_audit where actor_id=$1 and surface=$2',[ids[actor],surface]))[0].n; return n; };
try {
  for (const [name,id] of Object.entries(ids)) await db.query('insert into auth.users(id,email) values($1,$2)',[id,name+'@example.test']);
  await db.query("update public.accounts set platform_role='super_admin' where id=$1",[ids.super]);
  await as('super'); await call('set_account_access',[ids.manager,'survey_manager','active']);
  const org = await call('save_organization',[null,{name:'HIGH NGO',status:'active'}]);
  const other = await call('save_organization',[null,{name:'HIGH Other',status:'active'}]);
  await call('set_membership',[org,ids.ngo,'ngo_admin','active']);
  await call('set_membership',[other,ids.otherngo,'ngo_admin','active']);
  for (const u of ['pm','pm2','focal','focal2']) await call('set_membership',[org,ids[u],'member','active']);
  const geo = await call('save_geography',[null,null,'province','HIGH Province','HGP','fixture',true]);
  const division = await call('save_geography',[null,geo,'division','HIGH Division','HGD','fixture',true]);
  const districtA = await call('save_geography',[null,division,'district','HIGH District A','HGDA','fixture',true]);
  const districtB = await call('save_geography',[null,division,'district','HIGH District B','HGDB','fixture',true]);
  await root(); await db.query("update public.volunteer_profiles set status='verified' where user_id in ($1,$2)",[ids.a,ids.b]);
  await as('a'); /* 00910: permanent sharing retired; relationship via application/assignment */
  await as('b'); /* 00910: permanent sharing retired; relationship via application/assignment */
  await as('manager');
  const q=(id,type,extra={})=>({id,label:id,type,required:false,...extra});
  await call('publish_survey_template',['HIGH capture',[
    q('gps','gps'),q('identity','identity'),q('phone','phone'),q('note','text'),
    q('household','household'),q('photo','photo'),q('document','document')]]);
  const template=(await rows('select id from public.survey_templates'))[0].id;
  const dates=(await rows("select (current_date-1)::text start,(current_date+3)::text end"))[0];
  const project=await call('create_survey_project',[org,'HIGH pilot',template,geo,100,dates.start,dates.end,'Assess needs','high-consent-v1','Explain collection, guardian consent and private evidence storage.']);
  const project2=await call('create_survey_project',[org,'HIGH other project',template,geo,100,dates.start,dates.end,'Assess needs','high-consent-v1','Explain collection, guardian consent and private evidence storage.']);
  await as('ngo');
  await call('assign_project_staff',[project,ids.pm,'project_manager',[],dates.start,dates.end]);
  await call('assign_project_staff',[project2,ids.pm2,'project_manager',[],dates.start,dates.end]);
  await call('assign_project_staff',[project,ids.focal,'area_focal_person',[districtA],dates.start,dates.end]);
  await call('assign_project_staff',[project,ids.focal2,'area_focal_person',[districtB],dates.start,dates.end]);
  await acceptCollectionFixture(db,project,ids.a); await call('set_survey_assignment',[project,ids.a,true]);
  await call('set_survey_assignment_scope',[project,ids.a,districtA,true]);
  await acceptCollectionFixture(db,project,ids.b); await call('set_survey_assignment',[project,ids.b,true]);
  const consent={agreed:true,method:'verbal',representative:'Guardian Test',relationship:'Mother',governance_version:0,capture_authority:'representative'};
  const sensitive={gps:{latitude:25.123,longitude:67.456,accuracy:10,captured_at:new Date().toISOString()},
    identity:'3520212345671',phone:'+923001234567',note:'visible note',
    household:[{full_name:'Member One',birth_date:'2015-01-01',relationship:'Child'}]};
  const save=(answers,submit=true,name='Adult Respondent')=>call('save_survey_response',[null,project,null,null,name,'1990-01-01','Test household '+name,answers,consent,submit,0]);
  await as('a');
  const resp1=await save(sensitive);

  // ---- Package 1: direct raw reads denied, metadata allowed
  await ok('H-1 direct SELECT on answers/consent/identity_snapshot/revision snapshot denied for all authenticated', async () => {
    for (const who of ['super','ngo','pm','a']) {
      await as(who);
      await deny(()=>rows('select answers from public.survey_responses where id=$1',[resp1]),/permission denied/);
      await deny(()=>rows('select consent from public.survey_responses where id=$1',[resp1]),/permission denied/);
      await deny(()=>rows('select identity_snapshot from public.survey_responses where id=$1',[resp1]),/permission denied/);
      await deny(()=>rows('select * from public.survey_responses where id=$1',[resp1]),/permission denied/);
      await deny(()=>rows('select snapshot from public.survey_response_revisions where response_id=$1',[resp1]),/permission denied/);
      await deny(()=>rows('select detail from public.consent_ledger'),/permission denied/);
    }
    await as('ngo');
    const meta=await rows('select id,status,version from public.survey_responses where id=$1',[resp1]);
    assert.equal(meta.length,1);
  });

  const detail=async(who)=>{ await as(who); return call('survey_response_detail',[resp1]); };
  await ok('H-1 platform admin/survey manager/org admin without break-glass or capability get redacted detail+list', async () => {
    for (const who of ['super','manager','ngo']) {
      const d=await detail(who);
      assert.equal(d.answers.gps.latitude,null,who);
      assert.equal(d.answers.gps.longitude,null,who);
      assert.equal(d.answers.identity,null,who);
      assert.equal(d.answers.phone,null,who);
      assert.equal(d.answers.note,'visible note',who);
      assert.equal(d.answers.household[0].birth_date,null,who);
      assert.equal(d.consent.representative,undefined,who);
      assert.equal(d.identity_snapshot.redacted,true,who);
      assert.equal(d.sensitive_redacted,true,who);
      assert.equal(d.consent_withdrawn,false,who);
      const page=await call('survey_responses_page',[project,null,0,50]);
      const row=page.rows.find(r=>r.id===resp1);
      assert.equal(row.answers.gps.latitude,null,who+' list');
      assert.equal(row.answers.identity,null,who+' list');
    }
  });
  await ok('H-1 project manager exact for own project + audit row; other-project manager refused', async () => {
    const before=await auditCount('pm','survey_response_detail');
    const d=await detail('pm');
    assert.equal(d.answers.gps.latitude,25.123);
    assert.equal(d.answers.identity,'3520212345671');
    assert.equal(d.exact_access,true);
    assert.equal(await auditCount('pm','survey_response_detail'),before+1);
    await root();
    const audit=await rows("select access_level,exact_row_count from public.exact_gps_read_audit where actor_id=$1 and surface='survey_response_detail' order by id desc limit 1",[ids.pm]);
    assert.equal(audit[0].access_level,'project_manager');
    await as('pm2');
    await deny(()=>call('survey_response_detail',[resp1]),/unavailable/);
  });
  await ok('H-1 area focal exact in-area + audit; focal outside area refused', async () => {
    const d=await detail('focal');
    assert.equal(d.answers.gps.latitude,25.123);
    await root();
    const audit=await rows("select access_level from public.exact_gps_read_audit where actor_id=$1 order by id desc limit 1",[ids.focal]);
    assert.equal(audit[0].access_level,'area_focal_person');
    await as('focal2');
    await deny(()=>call('survey_response_detail',[resp1]),/unavailable/);
  });
  await ok('H-1 collector own exact preserved without audit; peer worker refused and list empty', async () => {
    const before=await auditCount('a','survey_response_detail');
    const d=await detail('a');
    assert.equal(d.answers.gps.latitude,25.123);
    assert.equal(d.answers.phone,'+923001234567');
    assert.equal(await auditCount('a','survey_response_detail'),before);
    await as('b');
    await deny(()=>call('survey_response_detail',[resp1]),/unavailable/);
    const page=await call('survey_responses_page',[project,null,0,50]);
    assert.equal(page.rows.length,0);
    await deny(()=>call('survey_response_revisions_page',[resp1,50]),/unavailable/);
  });
  await ok('H-1 revisions redacted for org admin, exact for PM with audit', async () => {
    await as('ngo');
    const rev=await call('survey_response_revisions_page',[resp1,50]);
    assert.ok(rev.rows.length>=1);
    assert.equal(rev.rows[0].snapshot.answers.gps.latitude,null);
    assert.equal(rev.rows[0].snapshot.answers.identity,null);
    const before=await auditCount('pm','survey_response_revisions');
    await as('pm');
    const rev2=await call('survey_response_revisions_page',[resp1,50]);
    assert.equal(rev2.rows[0].snapshot.answers.gps.latitude,25.123);
    assert.equal(await auditCount('pm','survey_response_revisions'),before+1);
  });
  await ok('H-1 break-glass platform exact + audit; org capability exact', async () => {
    await as('super');
    await call('request_exact_gps_break_glass',[project,'Investigate HIGH redaction fixture',60]);
    const d=await detail('super');
    assert.equal(d.answers.gps.latitude,25.123);
    await root();
    const audit=await rows("select access_level,reason from public.exact_gps_read_audit where actor_id=$1 order by id desc limit 1",[ids.super]);
    assert.equal(audit[0].access_level,'break_glass');
    assert.match(audit[0].reason,/Investigate HIGH/);
    await as('super');
    const g=await call('grant_exact_gps_capability',[org,ids.ngo,'HIGH oversight capability review',30]);
    const d2=await detail('ngo');
    assert.equal(d2.answers.identity,'3520212345671');
    await as('super'); await call('revoke_exact_gps_capability',[g.id,'Review complete']);
    const d3=await detail('ngo');
    assert.equal(d3.answers.identity,null);
  });
  await ok('H-1 withdrawn consent: reviewer content redacted even for PM, approval blocked, collector retained', async () => {
    await as('ngo');
    const w=await call('withdraw_survey_consent',[resp1,'Subject withdrew']);
    assert.equal(w.withdrawn,true);
    const d=await detail('pm');
    assert.equal(d.consent_withdrawn,true);
    assert.deepEqual(d.answers,{});
    assert.equal(d.consent.redacted,true);
    assert.equal(d.identity_snapshot.redacted,true);
    const page=await (async()=>{ await as('pm'); return call('survey_responses_page',[project,null,0,50]); })();
    assert.deepEqual(page.rows.find(r=>r.id===resp1).answers,{});
    const v=(await (async()=>{ await as('pm'); return rows('select version from public.survey_responses where id=$1',[resp1]); })())[0].version;
    await deny(()=>call('review_survey_response',[resp1,'approved','Looks complete',v]),/withdrawn/);
    const own=await detail('a');
    assert.equal(own.answers.gps.latitude,25.123);
    assert.equal(own.consent_withdrawn,true);
  });

  // ---- Package 2: content-bound quarantine
  const reserve=async(id,question='photo',mime='image/jpeg',hash=HASH)=>{
    await as('a');
    return call('reserve_offline_capture_file',[id,project,question,'evidence.jpg',mime,10,consent,hash]);
  };
  const upload=async(id,mime='image/jpeg')=>{ await root();
    await db.query("insert into storage.objects(bucket_id,name,metadata) values('survey-capture',$1,$2) on conflict (bucket_id,name) do nothing",[id,{size:10,mimetype:mime}]); };
  const fileA=crypto.randomUUID();
  await ok('H-2 reserve->release->upload sequence fails: release and scan refused before finalize', async () => {
    await reserve(fileA);
    await as('ngo');
    await deny(()=>call('release_survey_capture_from_quarantine',[fileA,'Release before upload attempt']),/not been uploaded|finalized/);
    await upload(fileA);
    await as('ngo');
    await deny(()=>call('release_survey_capture_from_quarantine',[fileA,'Release before finalize attempt']),/finalized/);
    await db.exec('RESET ROLE'); await db.exec('SET ROLE service_role');
    await deny(()=>call('record_survey_capture_scan_result',[fileA,'pass','scanner-x',HASH]),/finalized/);
    await as('a');
    await deny(()=>call('finalize_survey_capture_file',[fileA,HASH,'image/png']),/content type/);
    const fin=await call('finalize_survey_capture_file',[fileA,HASH,'image/jpeg']);
    assert.equal(fin.finalized,true);
    const again=await call('finalize_survey_capture_file',[fileA,HASH,'image/jpeg']);
    assert.equal(again.already_finalized,true);
    await deny(()=>call('finalize_survey_capture_file',[fileA,WRONG,'image/jpeg']),/already finalized/);
    await as('ngo');
    const rel=await call('release_survey_capture_from_quarantine',[fileA,'Reviewed finalized evidence']);
    assert.equal(rel.released,true);
    // Upload after release refused by storage policy (object removed to simulate late bytes).
    await root(); await db.query("delete from storage.objects where bucket_id='survey-capture' and name=$1",[fileA]);
    await as('a');
    await deny(()=>db.query("insert into storage.objects(bucket_id,name,metadata) values('survey-capture',$1,$2)",[fileA,{size:10,mimetype:'image/jpeg'}]),/row-level security/);
    await upload(fileA);
  });
  await ok('H-2 finalize hash mismatch flags fail; reviewer verified-hash release after re-finalize', async () => {
    const fileC=crypto.randomUUID();
    await reserve(fileC);
    await upload(fileC);
    await as('a');
    const bad=await call('finalize_survey_capture_file',[fileC,WRONG,'image/jpeg']);
    assert.equal(bad.finalized,false); assert.equal(bad.hash_mismatch,true);
    await as('ngo');
    await deny(()=>call('release_survey_capture_from_quarantine',[fileC,'Release mismatched content',HASH]),/finalized/);
    await as('a');
    const fin=await call('finalize_survey_capture_file',[fileC,HASH,'image/jpeg']);
    assert.equal(fin.finalized,true);
    await as('ngo');
    const bare=await call('release_survey_capture_from_quarantine',[fileC,'Release without hash check']);
    assert.equal(bare.released,false);
    const good=await call('release_survey_capture_from_quarantine',[fileC,'Verified bytes against pin',HASH]);
    assert.equal(good.released,true);
  });
  await ok('H-2 scan pass requires finalized content and scanner hash matching pin', async () => {
    const fileE=crypto.randomUUID();
    await reserve(fileE,'document','application/pdf');
    await upload(fileE,'application/pdf');
    await as('a');
    await call('finalize_survey_capture_file',[fileE,HASH,'application/pdf']);
    await db.exec('RESET ROLE'); await db.exec('SET ROLE service_role');
    await deny(()=>call('record_survey_capture_scan_result',[fileE,'pass','scanner-x',null]),/scanner-computed hash/);
    const wrong=await call('record_survey_capture_scan_result',[fileE,'pass','scanner-x',WRONG]);
    assert.equal(wrong.scan_status,'fail'); assert.equal(wrong.hash_mismatch,true);
    const pass=await call('record_survey_capture_scan_result',[fileE,'pass','scanner-x',HASH]);
    assert.equal(pass.scan_status,'pass');
    await as('a');
  });
  await ok('H-2 single-use binding: bound file cannot move to another response/person; same-response edit keeps it', async () => {
    await as('a');
    const resp2=await save({photo:fileA,note:'with evidence'},false,'Second Respondent');
    await root();
    const bound=(await rows('select bound_response_id,bound_person_id from public.survey_capture_files where id=$1',[fileA]))[0];
    assert.equal(bound.bound_response_id,resp2);
    assert.ok(bound.bound_person_id);
    await as('a');
    await deny(()=>save({photo:fileA,note:'reuse attempt'},false,'Third Respondent'),/already bound/);
    const v=(await rows('select version from public.survey_responses where id=$1',[resp2]))[0].version;
    const edited=await call('save_survey_response',[resp2,project,null,null,null,null,null,{photo:fileA,note:'edited same response'},consent,true,v]);
    assert.equal(edited,resp2);
  });
  await ok('H-2 legacy_unscanned not approvable until explicit reviewer acknowledgement release', async () => {
    const legacy=crypto.randomUUID();
    await root();
    const geoId=(await rows('select collection_geography_id from public.survey_capture_files where id=$1',[fileA]))[0].collection_geography_id;
    await db.query(`insert into public.survey_capture_files(id,project_id,collector_id,question_id,object_name,filename,mime_type,size_bytes,consent,collection_geography_id,scan_status,content_state)
      values($1,$2,$3,'photo',$5,'old.jpg','image/jpeg',10,'{}'::jsonb,$4,'legacy_unscanned','legacy')`,[legacy,project,ids.a,geoId,legacy]);
    await upload(legacy);
    await as('a');
    const resp3=await save({photo:legacy,note:'legacy evidence'},true,'Legacy Respondent');
    const v=(await rows('select version from public.survey_responses where id=$1',[resp3]))[0].version;
    await as('ngo');
    await deny(()=>call('review_survey_response',[resp3,'approved','Approve legacy evidence',v]),/quarantined/);
    await deny(()=>call('release_survey_capture_from_quarantine',[legacy,'Release legacy without ack']),/not found/);
    const rel=await call('release_survey_capture_from_quarantine',[legacy,'Acknowledged unscanned legacy evidence',null,true]);
    assert.equal(rel.released,true); assert.equal(rel.legacy_acknowledged,true);
    await root();
    const f=(await rows('select scan_status,legacy_acknowledged_by from public.survey_capture_files where id=$1',[legacy]))[0];
    assert.equal(f.scan_status,'manual_release');
    assert.equal(f.legacy_acknowledged_by,ids.ngo);
    await as('ngo');
    await call('review_survey_response',[resp3,'approved','Approve after legacy acknowledgement',v]);
    const st=(await rows('select status from public.survey_responses where id=$1',[resp3]))[0].status;
    assert.equal(st,'approved');
  });
  await ok('static: UI off raw response select(*), finalize wired, residual documented', async () => {
    const walk=(dir)=>readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(dir+'/'+e.name):[dir+'/'+e.name]);
    const src=walk('src').filter(f=>/\.(ts|tsx)$/.test(f)).map(f=>[f,readFileSync(f,'utf8')]);
    for (const [f,s] of src) {
      assert.doesNotMatch(s,/from\(["']survey_responses["']\)\s*\.select\(["']\*["']\)/,f);
      assert.doesNotMatch(s,/from\(["']survey_response_revisions["']\)\s*\.select\(["']\*["']\)/,f);
    }
    const detailSrc=readFileSync('src/features/surveys/SurveyProjectDetail.tsx','utf8');
    assert.match(detailSrc,/survey_responses_page/);
    assert.match(detailSrc,/survey_response_revisions_page/);
    const attach=readFileSync('src/features/surveys/fieldAttachments.ts','utf8');
    assert.match(attach,/finalize_survey_capture_file/);
    const doc=readFileSync('docs/SURVEY-REDACTION-QUARANTINE.md','utf8');
    assert.match(doc,/cannot read storage bytes/i);
    assert.match(doc,/manual reviewer release remains the\s+scanner/i);
    assert.match(doc,/00840/);
  });
  console.log(`${passed} survey HIGH scenarios passed`);
} finally { await db.close(); }
