// Consent ordering 00940 (offline-sync audit HIGH B1): a form queued
// before a consent withdrawal must not re-grant consent on sync.
// Negative tests first-class; explicit fresh re-consent still works.
import { acceptCollectionFixture } from './accepted-collection-fixture.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schemaDb } from './schema-test-db.mjs';
const db = await schemaDb(); let passed = 0;
const ids = Object.fromEntries(['super','manager','ngo','a'].map((n,i)=>[n,`94000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`]));
const rows = async (q,p=[]) => (await db.query(q,p)).rows;
async function as(n){ await db.exec('RESET ROLE'); await db.query("select set_config('request.jwt.claim.sub',$1,false)",[ids[n]||'']); await db.exec('SET ROLE '+(n?'authenticated':'anon')); }
async function root(){ await db.exec('RESET ROLE'); await db.query("select set_config('request.jwt.claim.sub','',false)"); }
async function call(n,a){ if(n==='save_survey_response') a=[...a,crypto.randomUUID()]; return (await rows(`select public.${n}(${a.map((_,i)=>'$'+(i+1)).join(',')}) result`,a))[0].result; }
async function ok(n,f){ await f(); passed++; console.log('PASS '+n); }
const ledger=async(person)=>{ await root(); return (await rows("select event_type from public.consent_ledger where subject_type='beneficiary' and subject_id=$1 and purpose='survey_participation' order by id",[person])).map(r=>r.event_type); };
const versionOf=async(resp)=>{ await root(); return (await rows('select version,person_id,status from public.survey_responses where id=$1',[resp]))[0]; };
try {
  for (const [name,id] of Object.entries(ids)) await db.query('insert into auth.users(id,email) values($1,$2)',[id,name+'@example.test']);
  await db.query("update public.accounts set platform_role='super_admin' where id=$1",[ids.super]);
  await as('super'); await call('set_account_access',[ids.manager,'survey_manager','active']);
  const org = await call('save_organization',[null,{name:'Ordering NGO',status:'active'}]);
  await call('set_membership',[org,ids.ngo,'ngo_admin','active']);
  const geo = await call('save_geography',[null,null,'province','Ordering Province','OP','Synthetic fixture',true]);
  await root(); await db.query("update public.volunteer_profiles set status='verified' where user_id=$1",[ids.a]);
  await as('manager');
  const q=(id,type,extra={})=>({id,label:id,type,required:false,...extra});
  await call('publish_survey_template',['Ordering capture',[q('note','text'),q('phone','phone')]]);
  const template=(await rows('select id from public.survey_templates'))[0].id;
  const dates=(await rows("select (current_date-1)::text start,(current_date+3)::text end"))[0];
  const project=await call('create_survey_project',[org,'Ordering pilot',template,geo,100,dates.start,dates.end,'Assess needs','ordering-consent-v1','Explain collection and consent.']);
  await acceptCollectionFixture(db,project,ids.a); await call('set_survey_assignment',[project,ids.a,true]);
  const base={agreed:true,method:'verbal',representative:'Guardian Test',relationship:'Mother',governance_version:0,capture_authority:'representative'};
  const stamped=(iso)=>({...base,consent_captured_at:iso});
  const nowIso=()=>new Date().toISOString();
  const pastIso=()=>new Date(Date.now()-3600_000).toISOString();
  const saveNew=(name,cons)=>call('save_survey_response',[null,project,null,null,name,'1990-01-01','Household '+name,{note:'first',phone:'+923001234567'},cons,false,0]);
  const edit=(resp,version,cons,submit,note='edited')=>call('save_survey_response',[resp,project,null,null,null,null,null,{note,phone:'+923001234567'},cons,submit,version]);

  await as('a');
  const resp1=await saveNew('Adult One',stamped(nowIso()));
  const person1=(await versionOf(resp1)).person_id;
  await ok('normal online save unchanged: grant recorded, no withdrawal flag', async () => {
    await as('a');
    assert.deepEqual(await ledger(person1),['granted']);
    await as('a'); const d=await call('survey_response_detail',[resp1]);
    assert.equal(d.consent_withdrawn,false);
    assert.equal(d.consent.consent_withdrawal_stands,false);
    const v=(await versionOf(resp1)).version; await as('a');
    await edit(resp1,v,stamped(nowIso()),false);
    assert.deepEqual(await ledger(person1),['granted'],'draft edit must not duplicate grant');
  });

  // Subject withdraws online while a queued edit (captured an hour ago)
  // is still on the collector's device.
  await as('a');
  const w=await call('withdraw_survey_consent',[resp1,'Subject withdrew']);
  assert.equal(w.withdrawn,true);
  const staleRequest=crypto.randomUUID();
  const staleStamp=pastIso();
  let staleVersion;
  await ok('withdraw then sync stale queued form: saved redacted, no granted row, approval blocked, audited', async () => {
    staleVersion=(await versionOf(resp1)).version; await as('a');
    const args=[resp1,project,null,null,null,null,null,{note:'queued before withdrawal',phone:'+923001234567'},stamped(staleStamp),true,staleVersion,staleRequest];
    const saved=(await rows(`select public.save_survey_response(${args.map((_,i)=>'$'+(i+1)).join(',')}) result`,args))[0].result;
    assert.equal(saved,resp1);
    assert.deepEqual(await ledger(person1),['granted','withdrawn'],'stale sync must not resurrect consent');
    const after=await versionOf(resp1);
    assert.equal(after.status,'submitted','response is stored, not rejected');
    await as('a');
    const own=await call('survey_response_detail',[resp1]);
    assert.equal(own.consent_withdrawn,true);
    assert.equal(own.consent.consent_withdrawal_stands,true);
    await as('ngo');
    const reviewer=await call('survey_response_detail',[resp1]);
    assert.equal(reviewer.consent_withdrawn,true);
    assert.deepEqual(reviewer.answers,{},'reviewer stays metadata-only after stale sync');
    await assert.rejects(call('review_survey_response',[resp1,'approved','Looks complete',after.version]),/withdrawn/);
    await root();
    const audit=await rows("select detail from public.audit_events where action='survey_save_consent_withdrawn'");
    assert.equal(audit.length,1);
    assert.equal(audit[0].detail.grant_suppressed,true);
    assert.equal(audit[0].detail.id,resp1);
  });

  await ok('idempotent replay of the stale queued save: same response, no new grant or audit', async () => {
    const before=await versionOf(resp1); await as('a');
    // Fingerprint covers consent incl. the stamp: replay uses the exact
    // queued args, as the device queue does.
    const args=[resp1,project,null,null,null,null,null,{note:'queued before withdrawal',phone:'+923001234567'},stamped(staleStamp),true,staleVersion,staleRequest];
    const saved=(await rows(`select public.save_survey_response(${args.map((_,i)=>'$'+(i+1)).join(',')}) result`,args))[0].result;
    assert.equal(saved,resp1);
    assert.equal((await versionOf(resp1)).version,before.version,'replay must not re-save');
    assert.deepEqual(await ledger(person1),['granted','withdrawn']);
    await root();
    const auditAfter=(await rows("select count(*)::int n from public.audit_events where action='survey_save_consent_withdrawn'"))[0].n;
    assert.equal(auditAfter,1);
  });

  await ok('legacy missing stamp after withdrawal never resurrects', async () => {
    const v=(await versionOf(resp1)).version; await as('ngo');
    await call('review_survey_response',[resp1,'correction_required','Consent withdrawn; re-consent required',v]);
    const v2=(await versionOf(resp1)).version; await as('a');
    await edit(resp1,v2,{...base},true,'legacy queued form');
    assert.deepEqual(await ledger(person1),['granted','withdrawn']);
    await as('a'); const d=await call('survey_response_detail',[resp1]);
    assert.equal(d.consent_withdrawn,true);
  });

  await ok('explicit fresh grant after withdrawal works and approval unblocks', async () => {
    const v=(await versionOf(resp1)).version; await as('ngo');
    await call('review_survey_response',[resp1,'correction_required','Obtain fresh consent',v]);
    const v2=(await versionOf(resp1)).version; await as('a');
    await edit(resp1,v2,stamped(nowIso()),true,'fresh re-consent captured');
    assert.deepEqual(await ledger(person1),['granted','withdrawn','granted']);
    await as('a'); const d=await call('survey_response_detail',[resp1]);
    assert.equal(d.consent_withdrawn,false);
    assert.equal(d.consent.consent_withdrawal_stands,false);
    const v3=(await versionOf(resp1)).version; await as('ngo');
    await call('review_survey_response',[resp1,'approved','Re-consented and complete',v3]);
    assert.equal((await versionOf(resp1)).status,'approved');
  });

  await ok('future-dated and invalid stamps do not resurrect', async () => {
    await as('a');
    const resp2=await saveNew('Adult Two',stamped(nowIso()));
    const person2=(await versionOf(resp2)).person_id; await as('a');
    await call('withdraw_survey_consent',[resp2,'Withdrew']);
    let v=(await versionOf(resp2)).version; await as('a');
    await edit(resp2,v,stamped(new Date(Date.now()+3600_000).toISOString()),false,'future stamp');
    assert.deepEqual(await ledger(person2),['granted','withdrawn'],'future stamp beyond skew bound must not resurrect');
    v=(await versionOf(resp2)).version; await as('a');
    await edit(resp2,v,stamped('not-a-timestamp'),false,'invalid stamp');
    assert.deepEqual(await ledger(person2),['granted','withdrawn'],'invalid stamp must not resurrect');
    // New response for the same withdrawn person with a stale stamp.
    await as('a');
    const resp3=await call('save_survey_response',[null,project,person2,null,null,null,null,{note:'stale new form'},stamped(pastIso()),true,0]);
    assert.ok(resp3);
    assert.deepEqual(await ledger(person2),['granted','withdrawn']);
    await as('a'); const d=await call('survey_response_detail',[resp3]);
    assert.equal(d.consent_withdrawn,true);
  });

  await ok('client wiring: stamp frozen at submit, withdrawn sync surfaces needs_attention', async () => {
    const form=readFileSync('src/features/surveys/SurveyForm.tsx','utf8');
    assert.match(form,/consent_captured_at:new Date\(\)\.toISOString\(\)/);
    const store=readFileSync('src/features/surveys/offlineSurveyStore.ts','utf8');
    assert.match(store,/failureKind = "consent_withdrawn"/);
    assert.match(store,/surveyConsentWithdrawn\(result\.data\)/);
    assert.match(store,/agreed: false/,'recovery must force explicit re-consent');
    const save=readFileSync('src/features/surveys/useSurveySave.ts','utf8');
    assert.match(save,/markQueuedSurveyConsentWithdrawn/);
    assert.match(save,/CONSENT_WITHDRAWN_SAVE_MESSAGE/);
    const status=readFileSync('src/features/surveys/SurveySyncStatus.tsx','utf8');
    assert.match(status,/failureKind==='consent_withdrawn'/);
    const migration=readFileSync('supabase/migrations/20261013000940_survey_consent_ordering.sql','utf8');
    assert.match(migration,/survey_save_consent_withdrawn/);
    assert.match(migration,/pg_advisory_xact_lock\(hashtext\('survey-consent:'/);
  });

  console.log(`${passed} consent-ordering 00940 scenarios PASS`);
} finally { await db.close(); }
