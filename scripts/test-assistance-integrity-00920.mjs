// Assistance integrity 00920 (operations audit HIGH 1+2): legacy
// record_assistance retired (exact replay only), one active approved
// request per need with explicit audited override, 30-day same-category /
// same-need duplicate window beyond exact match (amount/date variation
// refused without authorized override), same_person decisions counted,
// legitimate governed flow still works, delivery UI confirms amount.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {schemaDb} from './schema-test-db.mjs';

let passed=0;
const ok=async(name,fn)=>{await fn();passed+=1;console.log(`PASS ${name}`);};
const db=await schemaDb();
const rows=async(q,p=[])=>(await db.query(q,p)).rows;
const one=async(q,p=[])=>(await rows(q,p))[0];
const ids=Object.fromEntries(['super','ngo','pm','collector'].map((n,i)=>
  [n,`92000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`]));
async function as(name){
  await db.exec('RESET ROLE');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[name?ids[name]:'']);
  await db.exec(`SET ROLE ${name?'authenticated':'anon'}`);
}
async function root(){
  await db.exec('RESET ROLE');
  await db.query("select set_config('request.jwt.claim.sub','',false)");
}
const call=async(name,args)=>(await one(
  `select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) result`,args)).result;
const deny=(fn,re)=>assert.rejects(fn,re);
const uid=(prefix,n)=>`${prefix}9200000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const cid=n=>uid('b',n), nid=n=>uid('d',n), rid=n=>uid('c',n), pid=n=>uid('e',n), aid=n=>uid('f',n);

try{
  for(const [name,id] of Object.entries(ids))
    await db.query('insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3::jsonb)',
      [id,name+'@example.test',JSON.stringify({full_name:name})]);
  await db.query("update public.accounts set platform_role='super_admin' where id=$1",[ids.super]);
  await as('super');
  const org=await call('save_organization',[null,{name:'Integrity NGO',status:'active'}]);
  await call('set_membership',[org,ids.ngo,'ngo_admin','active']);
  await call('set_membership',[org,ids.pm,'member','active']);
  const geo=await call('save_geography',[null,null,'province','Integrity Province','I920','Fixture',true]);
  const template=await call('publish_survey_template',['Integrity Template',[{id:'need',label:'Need',type:'text',required:true}]]);
  const dates=await one("select ((now() at time zone 'UTC')::date-10)::text start,((now() at time zone 'UTC')::date+60)::text finish,((now() at time zone 'UTC')::date)::text today,((now() at time zone 'UTC')::date-1)::text yesterday,((now() at time zone 'UTC')::date-2)::text two_days_ago,((now() at time zone 'UTC')::date+30)::text next,((now() at time zone 'UTC')::date+7)::text desired,(now()+interval '2 day')::text schedule_start,(now()+interval '2 day 2 hour')::text schedule_end");
  const project=await call('create_survey_project',[org,'Integrity Project',template,geo,100,dates.start,dates.finish,'Execute approved assistance','v1','Explain assistance coordination and obtain consent.']);

  await as('ngo');
  await call('assign_project_staff',[project,ids.pm,'project_manager',[],dates.start,dates.finish]);

  await root();
  const household=(await one('insert into public.registry_households(project_id,label,geography_id,created_by) values($1,$2,$3,$4) returning id',[project,'Integrity Household',geo,ids.collector])).id;
  const person=await one('insert into public.registry_persons(project_id,household_id,full_name,birth_date,created_by) values($1,$2,$3,$4,$5) returning *',[project,household,'Saira Integrity','1988-08-08',ids.collector]);
  const response=await one("insert into public.survey_responses(project_id,person_id,collector_id,answers,consent,status,review_note,reviewed_by,reviewed_at,collection_geography_id) values($1,$2,$3,$4::jsonb,$5::jsonb,'approved',$6,$7,now(),$8) returning *",[project,person.id,ids.collector,JSON.stringify({need:'multiple'}),JSON.stringify({agreed:true,method:'verbal'}),'Approved integrity source',ids.ngo,geo]);
  // Pre-retirement historical ledger entry (root fixture).
  await db.query("insert into public.assistance_entries(id,project_id,person_id,kind,category,program,description,amount_pkr,delivered_on,funding_source,evidence_reference,identity_snapshot,created_by) values($1,$2,$3,'cash','housing','Historic shelter','Historic shelter support',4000,$4,'Historic fund','Receipt HIST-920',to_jsonb((select p from public.registry_persons p where p.id=$3)),$5)",
    [aid(90),project,person.id,dates.two_days_ago,ids.ngo]);

  await ok('legacy record_assistance refused for fresh entries and every amount/date/category variation',async()=>{
    await as('pm');
    await deny(()=>call('record_assistance',[aid(1),person.id,'cash','food','Direct food','Direct delivery',5000,null,null,dates.today,'Fund','Receipt D1',null]),/Direct assistance recording is retired.*Beneficiary cases/i);
    await deny(()=>call('record_assistance',[aid(2),person.id,'cash','food','Direct food','Direct delivery varied amount',5001,null,null,dates.yesterday,'Fund','Receipt D2',null]),/retired/i);
    await deny(()=>call('record_assistance',[aid(3),person.id,'goods','education','Direct kit','Direct kit varied category',null,1,'kit',dates.two_days_ago,'Fund','Receipt D3',null]),/retired/i);
    await as('ngo');
    await deny(()=>call('record_assistance',[aid(4),person.id,'cash','health','Direct health','Admin direct delivery',9000,null,null,dates.today,'Fund','Receipt D4',null]),/retired/i);
    await root();
    assert.equal((await one('select count(*)::int c from public.assistance_entries where id=any($1)',[[aid(1),aid(2),aid(3),aid(4)]])).c,0);
  });

  await ok('exact replay of a pre-retirement entry returns it and creates nothing; varied replay refused',async()=>{
    await as('ngo');
    assert.equal(await call('record_assistance',[aid(90),person.id,'cash','housing','Historic shelter','Historic shelter support',4000,null,null,dates.two_days_ago,'Historic fund','Receipt HIST-920',null]),aid(90));
    await deny(()=>call('record_assistance',[aid(90),person.id,'cash','housing','Historic shelter','Historic shelter support',4001,null,null,dates.two_days_ago,'Historic fund','Receipt HIST-920',null]),/retired/i);
    await root();
    assert.equal((await one('select count(*)::int c from public.assistance_entries where id=$1',[aid(90)])).c,1);
    assert.equal(Number((await one('select amount_pkr from public.assistance_entries where id=$1',[aid(90)])).amount_pkr),4000);
  });

  // Governed setup: case + needs.
  await as('ngo');
  await call('create_beneficiary_need',[nid(1),response.id,'food','Household requires monthly food support','high',dates.desired,'Approved food assessment']);
  await call('create_beneficiary_need',[nid(2),response.id,'health','Household requires health support','medium',dates.desired,'Approved health assessment']);
  await call('create_beneficiary_need',[nid(3),response.id,'education','Child requires school support','medium',dates.desired,'Approved education assessment']);
  await call('create_beneficiary_need',[nid(4),response.id,'livelihood','Household requires livelihood support','medium',dates.desired,'Approved livelihood assessment']);
  await as('pm');
  await call('create_beneficiary_case',[cid(1),person.id,response.id,nid(1),'Household assistance case','Coordinate approved support','high',dates.desired,'Open assistance case']);
  for(const n of [2,3,4]){
    const detail=await call('beneficiary_case_detail',[cid(1)]);
    await call('set_beneficiary_case_need',[cid(1),nid(n),true,'Add approved need to this case',detail.case.version,0]);
  }

  async function submittedRequest(id,need,category,program,amount){
    await as('pm');
    await call('create_assistance_request',[id,cid(1),need,'cash',category,program,'Approved support purpose for this need',amount,null,null,'high',dates.desired]);
    let d=await call('beneficiary_case_detail',[cid(1)]);
    await call('submit_assistance_request',[id,'Submit assistance need for NGO review',d.requests.find(x=>x.id===id).version]);
    d=await call('beneficiary_case_detail',[cid(1)]);
    return d.requests.find(x=>x.id===id);
  }
  async function readyPlan(plan,request){
    await as('pm');
    await call('create_assistance_distribution_plan',[plan,request,'distribution_site','Integrity distribution point','Field Team A','Verify beneficiary and approved request before handover','Prepare approved request for delivery']);
    let p=await one('select version from public.assistance_distribution_plans where id=$1 /* 00930: explicit safe columns */',[plan]);
    await call('schedule_assistance_distribution_plan',[plan,dates.schedule_start,dates.schedule_end,'Schedule approved assistance delivery',p.version]);
    p=await one('select version from public.assistance_distribution_plans where id=$1 /* 00930: explicit safe columns */',[plan]);
    await call('mark_assistance_distribution_plan_ready',[plan,'Team, venue and assistance package confirmed',p.version]);
    return one('select version from public.assistance_distribution_plans where id=$1 /* 00930: explicit safe columns */',[plan]);
  }

  let r1=await submittedRequest(rid(1),nid(1),'food','Monthly food support',5000);
  await ok('first approval for a need needs no override and stores none',async()=>{
    await as('ngo');
    await call('review_assistance_request',[rid(1),'approve','Approved for controlled distribution',r1.version]);
    await root();
    const r=await one('select status,need_override_reason from public.assistance_requests where id=$1',[rid(1)]);
    assert.equal(r.status,'approved');assert.equal(r.need_override_reason,null);
  });

  let r2=await submittedRequest(rid(2),nid(1),'food','Monthly food support top-up',6000);
  await ok('second active approved request for same need refused without explicit override',async()=>{
    await as('ngo');
    await deny(()=>call('review_assistance_request',[rid(2),'approve','Approve second request quietly',r2.version]),/Another approved assistance request already exists for this assessed need/i);
    await deny(()=>call('review_assistance_request',[rid(2),'approve','Approve second request quietly',r2.version,'short']),/override reason/i);
    await root();
    assert.equal((await one('select status from public.assistance_requests where id=$1',[rid(2)])).status,'submitted');
  });

  await ok('second approval with explicit override succeeds, is stored and audited',async()=>{
    await as('ngo');
    await call('review_assistance_request',[rid(2),'approve','Approved as documented exception',r2.version,'Household size verified larger; second active food request approved as exception']);
    await root();
    const r=await one('select status,need_override_reason,need_override_by,need_override_at from public.assistance_requests where id=$1',[rid(2)]);
    assert.equal(r.status,'approved');
    assert.match(r.need_override_reason,/second active food request/);
    assert.equal(r.need_override_by,ids.ngo);assert.ok(r.need_override_at);
    const audit=await one("select detail from public.audit_events where action='assistance_request_reviewed' and detail->>'request'=$1 order by created_at desc limit 1",[rid(2)]);
    assert.equal(audit.detail.need_override_used,true);
    assert.match(audit.detail.need_override_reason,/exception/);
    assert.deepEqual(audit.detail.conflicting_approved_requests,[rid(1)]);
  });

  const plan1=await readyPlan(pid(1),rid(1));
  const plan2=await readyPlan(pid(2),rid(2));

  await ok('legitimate governed delivery works and preview shows amount + window',async()=>{
    await as('pm');
    const preview=await call('assistance_duplicate_support_preview',[pid(1),dates.yesterday]);
    assert.equal(preview.blocking_count,0);
    assert.equal(Number(preview.requested_amount_pkr),5000);
    assert.equal(preview.window_days,30);
    assert.equal(await call('record_assistance_distribution_delivery',[pid(1),aid(11),'Food support delivered',dates.yesterday,'Food donor','Receipt FOOD-920-1',dates.next,null,plan1.version]),aid(11));
    // Idempotent replay, same details.
    assert.equal(await call('record_assistance_distribution_delivery',[pid(1),aid(11),'Food support delivered',dates.yesterday,'Food donor','Receipt FOOD-920-1',dates.next,null,plan1.version]),aid(11));
  });

  await ok('amount/date-varied second delivery same need+category refused without authorized override, then audited override works',async()=>{
    await as('pm');
    const preview=await call('assistance_duplicate_support_preview',[pid(2),dates.today]);
    assert.ok(preview.blocking_count>=1);
    assert.ok(preview.same_category_window_count>=1);
    assert.ok(preview.same_need_window_count>=1);
    assert.equal(Number(preview.requested_amount_pkr),6000);
    const plan=await one('select version from public.assistance_distribution_plans where id=$1 /* 00930: explicit safe columns */',[pid(2)]);
    await deny(()=>call('record_assistance_distribution_delivery',[pid(2),aid(12),'Food top-up delivered next day varied amount',dates.today,'Food donor','Receipt FOOD-920-2',null,null,plan.version]),/Duplicate-support review required/i);
    await deny(()=>call('record_assistance_distribution_delivery',[pid(2),aid(12),'Food top-up delivered next day varied amount',dates.today,'Food donor','Receipt FOOD-920-2',null,'PM attempts duplicate override alone',plan.version]),/NGO Admin or POEM/i);
    await as('ngo');
    await call('record_assistance_distribution_delivery',[pid(2),aid(12),'Food top-up delivered next day varied amount',dates.today,'Food donor','Receipt FOOD-920-2',null,'Verified larger household; controlled duplicate override approved',plan.version]);
    await root();
    const d=await one('select duplicate_override_reason,duplicate_snapshot from public.assistance_distribution_deliveries where assistance_id=$1',[aid(12)]);
    assert.match(d.duplicate_override_reason,/controlled duplicate override/);
    assert.ok(d.duplicate_snapshot.same_need_window_count>=1);
  });

  await ok('same-category varied amount on a different need is still blocked by the window',async()=>{
    const r3=await submittedRequest(rid(3),nid(2),'food','Food support via health need',7000);
    await as('ngo');
    await call('review_assistance_request',[rid(3),'approve','Approved for controlled distribution',r3.version]);
    const plan3=await readyPlan(pid(3),rid(3));
    await as('pm');
    const preview=await call('assistance_duplicate_support_preview',[pid(3),dates.today]);
    assert.ok(preview.same_category_window_count>=1);
    await deny(()=>call('record_assistance_distribution_delivery',[pid(3),aid(13),'Another food delivery varied amount',dates.today,'Food donor','Receipt FOOD-920-3',null,null,plan3.version]),/Duplicate-support review required/i);
  });

  await ok('different category and need within the window still delivers legitimately',async()=>{
    const r4=await submittedRequest(rid(4),nid(3),'education','School support',3000);
    await as('ngo');
    await call('review_assistance_request',[rid(4),'approve','Approved for controlled distribution',r4.version]);
    const plan4=await readyPlan(pid(4),rid(4));
    await as('pm');
    const preview=await call('assistance_duplicate_support_preview',[pid(4),dates.today]);
    assert.equal(preview.blocking_count,0);
    assert.equal(await call('record_assistance_distribution_delivery',[pid(4),aid(14),'School support delivered',dates.today,'Education donor','Receipt EDU-920',null,null,plan4.version]),aid(14));
  });

  await ok('intra-project same_person decision counts in duplicate evaluation',async()=>{
    await root();
    const person2=await one('insert into public.registry_persons(project_id,household_id,full_name,birth_date,created_by) values($1,$2,$3,$4,$5) returning *',[project,household,'Saira Integrity','1988-08-08',ids.collector]);
    await db.query("insert into public.assistance_entries(id,project_id,person_id,kind,category,program,description,amount_pkr,delivered_on,funding_source,evidence_reference,identity_snapshot,created_by) values($1,$2,$3,'cash','livelihood','Livelihood grant','Livelihood grant delivered',8000,$4,'Livelihood fund','Receipt LIV-920',to_jsonb((select p from public.registry_persons p where p.id=$3)),$5)",
      [aid(91),project,person2.id,dates.two_days_ago,ids.ngo]);
    const [a,b]=person.id<person2.id?[person,person2]:[person2,person];
    await db.query("insert into public.registry_match_decisions(project_id,person_a,person_b,status,reason,person_a_version,person_b_version,reviewed_by) values($1,$2,$3,'same_person','Confirmed same person from source documents',$4,$5,$6)",
      [project,a.id,b.id,a.version,b.version,ids.ngo]);
    const r5=await submittedRequest(rid(5),nid(4),'livelihood','Livelihood support',8500);
    await as('ngo');
    await call('review_assistance_request',[rid(5),'approve','Approved for controlled distribution',r5.version]);
    const plan5=await readyPlan(pid(5),rid(5));
    await as('pm');
    const preview=await call('assistance_duplicate_support_preview',[pid(5),dates.today]);
    assert.ok(preview.blocking_count>=1,'same_person history must block');
    assert.ok(preview.same_category_window_count>=1);
    await deny(()=>call('record_assistance_distribution_delivery',[pid(5),aid(15),'Livelihood support varied amount',dates.today,'Livelihood fund','Receipt LIV-920-2',null,null,plan5.version]),/Duplicate-support review required/i);
  });

  await ok('anonymous legacy and review calls are denied',async()=>{
    await as(null);
    await deny(()=>call('record_assistance',[aid(20),person.id,'cash','food','Anon','Anon delivery',100,null,null,dates.today,'Fund','Receipt ANON',null]),/permission denied/i);
    await deny(()=>call('review_assistance_request',[rid(1),'approve','Anon approval attempt',1]),/permission denied/i);
  });

  await ok('frontend is off the legacy path and delivery recording confirms amount first',async()=>{
    const panel=readFileSync('src/features/assistance/AssistancePanel.tsx','utf8');
    assert.doesNotMatch(panel,/record_assistance"|Record unplanned/);
    assert.match(panel,/Direct assistance recording is retired/);
    const cases=readFileSync('src/features/cases/BeneficiaryCasesWorkspace.tsx','utf8');
    assert.match(cases,/Amount to be recorded:/);
    assert.match(cases,/Confirm delivered assistance/);
    assert.match(cases,/Confirm and record/);
    assert.match(cases,/p_need_override_reason/);
    assert.match(cases,/Second active request override/);
  });

  console.log(`\n${passed} assistance-integrity 00920 scenarios PASS`);
}finally{await db.close()}
