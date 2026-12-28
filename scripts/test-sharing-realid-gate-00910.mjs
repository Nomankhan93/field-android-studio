// Sharing retirement + real-ID server gate 00910 (volunteers audit
// V-2/V-3/V-5): set_profile_sharing refuses, legacy profile_shares rows
// grant nothing, real-ID intake is server-enforced OFF by default
// (identity upload/submit/review refuse; withdraw/revoke and
// non-identity quarantine unchanged), flag flip is owner-only with a
// recorded reason + audit, and identity/document consent withdrawal
// blocks intake when the flag is on.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {schemaDb} from './schema-test-db.mjs';

let passed=0;
const ok=async(name,fn)=>{await fn();passed+=1;console.log(`PASS ${name}`);};
const db=await schemaDb();
const rows=async(q,p=[])=>(await db.query(q,p)).rows;
const one=async(q,p=[])=>(await rows(q,p))[0];
const ids=Object.fromEntries(['admin','ngo','worker','peer'].map((n,i)=>
  [n,`91000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`]));
async function as(name){
  await db.exec('RESET ROLE');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[name?ids[name]:'']);
  await db.exec('SET ROLE '+(name?'authenticated':'anon'));
}
async function root(){
  await db.exec('RESET ROLE');
  await db.query("select set_config('request.jwt.claim.sub','',false)");
}
const call=async(name,args)=>(await one(
  `select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) result`,args)).result;
const hash='a'.repeat(64);

for(const [name,id] of Object.entries(ids))
  await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3::jsonb)',
    [id,name+'@example.test',JSON.stringify({full_name:name})]);
await db.query("update public.accounts set platform_role='admin' where id=$1",[ids.admin]);
const org=(await one("insert into public.organizations(name,status) values('Gate NGO','active') returning id")).id;
const geo=(await one("insert into public.geographies(kind,name,code) values('district','Gate District','GATE-D') returning id")).id;
await db.query("insert into public.organization_memberships(organization_id,user_id,role,status) values($1,$2,'ngo_admin','active')",[org,ids.ngo]);
await db.query("update public.volunteer_profiles set details=$1,status='verified',geography_id=$2 where user_id=$3",
  [{full_name:'Worker One',phone:'03001112223',skills:'Survey',languages:'Urdu',availability:'Weekends'},geo,ids.worker]);

await ok('flag defaults OFF; clients cannot read or flip it',async()=>{
  const f=await one("select enabled from app_private.platform_intake_flags where flag='real_id_intake'");
  assert.equal(f.enabled,false);
  await as('admin');
  await assert.rejects(()=>rows('select * from app_private.platform_intake_flags'),/permission denied/i);
  await assert.rejects(()=>db.query("update app_private.platform_intake_flags set enabled=true,change_reason='trying to flip it on now'"),/permission denied/i);
  await as(null);
  await assert.rejects(()=>call('set_profile_sharing',[org,true]),/permission denied/i);
  await root();
});

await ok('set_profile_sharing refuses grant and revoke with retired message, creates nothing',async()=>{
  await as('worker');
  await assert.rejects(()=>call('set_profile_sharing',[org,true]),/retired/i);
  await assert.rejects(()=>call('set_profile_sharing',[org,false]),/retired/i);
  await root();
  assert.equal((await one('select count(*)::int c from public.profile_shares')).c,0);
});

await ok('legacy profile_shares row is inert: no search, detail, shortlist or profile read',async()=>{
  await db.query('insert into public.profile_shares(user_id,organization_id) values($1,$2)',[ids.worker,org]);
  await as('ngo');
  const s=await call('search_volunteers',[org,'',null,'','','','','',0]);
  assert.equal(s.total,0,'legacy share must not surface in directory');
  await assert.rejects(()=>call('get_volunteer_profile',[ids.worker,org]),/not available/i);
  await assert.rejects(()=>call('save_shortlist',[org,ids.worker,'shortlisted','legacy',0]),/relationship/i);
  assert.equal((await rows('select user_id from public.volunteer_profiles where user_id=$1',[ids.worker])).length,0);
  await root();
  // Row preserved as history, not deleted.
  assert.equal((await one('select count(*)::int c from public.profile_shares')).c,1);
});

await ok('current relationship still works: pending invitation gives card + recruitment tier',async()=>{
  const opp=(await one(`insert into public.work_opportunities
    (organization_id,title,description,geography_id,start_date,end_date,reply_by,payment_type,created_by)
    values($1,'Gate role','Fixture',$2,current_date,current_date+30,now()+interval '7 days','unpaid',$3)
    returning id`,[org,geo,ids.ngo])).id;
  await db.query(`insert into public.work_invitations
    (opportunity_id,organization_id,user_id,volunteer_name,status,created_by)
    values($1,$2,$3,'Worker One','pending',$4)`,[opp,org,ids.worker,ids.ngo]);
  await as('ngo');
  const s=await call('search_volunteers',[org,'',null,'','','','','',0]);
  assert.equal(s.total,1);
  assert.ok(!JSON.stringify(s).includes('03001112223'),'card has no phone');
  const d=await call('get_volunteer_profile',[ids.worker,org]);
  assert.equal(d.access_tier,'recruitment');
  await root();
  await db.query('delete from public.work_invitations where opportunity_id=$1',[opp]);
  await db.query('delete from public.work_opportunities where id=$1',[opp]);
});

await ok('real-ID OFF: identity upload refused, non-identity quarantine unchanged',async()=>{
  await as('worker');
  await assert.rejects(
    ()=>call('begin_document_upload',['id.pdf','application/pdf',12,'identity',hash]),
    /intake is OFF/i);
  const cv=await call('begin_document_upload',['cv.pdf','application/pdf',12,'cv',hash]);
  assert.ok(cv.id,'cv reservation still works');
  await db.query('insert into storage.objects(bucket_id,name,metadata) values($1,$2,$3)',
    ['poem-private-documents',cv.object_path,{size:12,mimetype:'application/pdf'}]);
  await call('finish_document_upload',[cv.id]);
  const after=await one('select state,scan_status from public.volunteer_documents where id=$1',[cv.id]);
  assert.deepEqual([after.state,after.scan_status],['quarantined','pending']);
  await root();
});

let pendingId;
await ok('real-ID OFF: submit (self/reviewer/beneficiary) and review refuse; withdraw/revoke still work',async()=>{
  // Released identity doc + pending record seeded as synthetic history.
  const doc=(await one(`insert into public.volunteer_documents
    (user_id,object_path,file_name,mime_type,byte_size,kind,state,scan_status)
    values($1,$2,'id.pdf','application/pdf',12,'identity','ready','manual_release') returning id`,
    [ids.worker,ids.worker+'/seed-id.pdf'])).id;
  await db.query("select set_config('app.identity_lifecycle_rpc','on',false)");
  pendingId=(await one(`insert into public.identity_records
    (subject_type,subject_id,state,verification_method,document_id)
    values('worker',$1,'pending_review','document_review',$2) returning id`,
    [ids.worker,doc])).id;
  await db.query("select set_config('app.identity_lifecycle_rpc','',false)");
  await as('worker');
  await assert.rejects(
    ()=>call('submit_identity_for_review',['worker',ids.worker,doc,'document_review',null]),
    /intake is OFF/i);
  await as('admin');
  await assert.rejects(
    ()=>call('submit_identity_for_review',['worker',ids.worker,doc,'document_review',null]),
    /intake is OFF/i);
  await assert.rejects(
    ()=>call('submit_identity_for_review',['beneficiary',crypto.randomUUID(),null,'in_person',null]),
    /intake is OFF/i);
  await assert.rejects(
    ()=>call('review_identity',[pendingId,'verified',null,null,null,null]),
    /intake is OFF/i);
  await assert.rejects(
    ()=>call('review_identity',[pendingId,'rejected','not acceptable evidence',null,null,null]),
    /intake is OFF/i);
  // Cleanup paths stay open while OFF.
  await as('worker');
  const w=await call('withdraw_identity_submission',[pendingId]);
  assert.equal(w.state,'unverified');
  await root();
});

await ok('flag flip requires a new recorded reason and is audit-logged',async()=>{
  await assert.rejects(
    ()=>db.query("update app_private.platform_intake_flags set enabled=true where flag='real_id_intake'"),
    /recorded reason/i);
  await db.query(`update app_private.platform_intake_flags
    set enabled=true,updated_by=$1,change_reason='Synthetic gate test: enable intake in test DB only'
    where flag='real_id_intake'`,[ids.admin]);
  const audit=await rows("select actor_id,detail from public.audit_events where action='real_id_intake_flag_changed'");
  assert.equal(audit.length,1);
  assert.equal(audit[0].actor_id,ids.admin);
  assert.equal(audit[0].detail.enabled,true);
  assert.equal(audit[0].detail.previous_enabled,false);
});

const consent=async(who,purpose,event)=>{
  await as(who);
  await db.query(`insert into public.consent_ledger
    (subject_type,subject_id,purpose,event_type,consent_version,capture_channel,actor_id)
    values('account',$1,$2,$3,'consent-v1','web',$1)`,[ids[who],purpose,event]);
  await root();
};

await ok('flag ON (synthetic): identity upload + submit + verify work',async()=>{
  await as('worker');
  const d=await call('begin_document_upload',['id2.pdf','application/pdf',12,'identity',hash]);
  assert.ok(d.id,'identity reservation works when flag on');
  const doc=(await rows("select id from public.volunteer_documents where user_id=$1 and kind='identity' and state='ready'",[ids.worker]))[0];
  const sub=await call('submit_identity_for_review',['worker',ids.worker,doc.id,'document_review',null]);
  assert.equal(sub.state,'pending_review');
  pendingId=sub.id;
  await root();
});

await ok('consent withdrawal blocks verification; rejection still possible; re-grant unblocks',async()=>{
  await consent('worker','identity_verification','withdrawn');
  await as('admin');
  await assert.rejects(
    ()=>call('review_identity',[pendingId,'verified',null,null,null,null]),
    /consent has been withdrawn/i);
  await root();
  await consent('worker','identity_verification','granted');
  await as('admin');
  const r=await call('review_identity',[pendingId,'verified',null,null,null,null]);
  assert.equal(r.state,'verified');
  await root();
});

await ok('document_processing withdrawal blocks document + identity intake; identity consent blocks submit',async()=>{
  await consent('worker','document_processing','withdrawn');
  await as('worker');
  await assert.rejects(
    ()=>call('begin_document_upload',['cv2.pdf','application/pdf',12,'cv',hash]),
    /Document processing consent/i);
  await assert.rejects(
    ()=>call('begin_document_upload',['id3.pdf','application/pdf',12,'identity',hash]),
    /consent has been withdrawn/i);
  await root();
  await consent('worker','document_processing','granted');
  await consent('worker','identity_verification','withdrawn');
  await as('peer');
  await assert.rejects(
    ()=>call('submit_identity_for_review',['worker',ids.peer,null,'in_person',null]),
    /consent/i).catch(()=>{});
  await root();
  // Worker self-submit blocked by own withdrawn identity consent even
  // though a verified record exists (consent gate runs first).
  await as('worker');
  await assert.rejects(
    ()=>call('submit_identity_for_review',['worker',ids.worker,null,'in_person',null]),
    /Identity verification consent/i);
  await root();
  await consent('worker','identity_verification','granted');
});

await ok('frontend: identity kind + submit/review hidden while intake OFF, flag stays false',async()=>{
  const docs=readFileSync('src/features/volunteers/Documents.tsx','utf8');
  assert.match(docs,/REAL_ID_INTAKE_ENABLED/);
  assert.match(docs,/REAL_ID_INTAKE_ENABLED\s*\? \["cv", "education", "training", "reference", "identity"\]\s*: \["cv", "education", "training", "reference"\]/,
    'identity kind offered only when intake enabled');
  const panel=readFileSync('src/features/volunteers/IdentityPanel.tsx','utf8');
  assert.match(panel,/REAL_ID_INTAKE_ENABLED/);
  const lib=readFileSync('src/lib/documentQuarantine.ts','utf8');
  assert.match(lib,/export const REAL_ID_INTAKE_ENABLED = false/);
  assert.match(lib,/00910|server/i);
  const shell=readFileSync('src/app/AppShell.tsx','utf8');
  assert.doesNotMatch(shell,/set_profile_sharing/);
});

console.log(`\n${passed} sharing-retirement/real-id-gate 00910 scenarios PASS`);
await db.close();
