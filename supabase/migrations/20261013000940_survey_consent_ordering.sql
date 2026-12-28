-- 00940: consent ordering fix (offline-sync audit 2026-12-28, HIGH B1).
--
-- Problem: save_survey_response_v21 (final in 00840) never checked
-- survey_consent_withdrawn. Its grant-suppression inserted a fresh
-- 'granted' consent-ledger row after a withdrawal, so a form queued
-- offline before the subject withdrew re-granted consent on sync,
-- lifting 00840 reviewer redaction and the approval block with no new
-- consent event. Sync args carried no capture time, so the server
-- could not tell a stale queued form from a fresh re-consent.
--
-- Fix: the client stamps p_consent.consent_captured_at at form submit
-- (queued args freeze the stamp). In the save path, when the latest
-- survey_participation ledger event for the person is 'withdrawn':
--   * capture strictly after the withdrawal (and not >5 minutes in
--     the future, clock-skew bound) = explicit fresh re-consent; the
--     grant is recorded normally, annotated reconsent_after_withdrawal.
--   * capture at/before the withdrawal, missing, invalid, or legacy
--     (pre-00940 queue rows) = withdrawal stands. No granted row is
--     inserted; the response is still saved and stays metadata-only /
--     redacted for reviewers with approval blocked (00840 semantics,
--     keyed off the unchanged latest ledger event); the save is
--     audited (survey_save_consent_withdrawn, grant_suppressed) and
--     the stored consent snapshot records consent_withdrawal_stands.
--     The client surfaces this as needs_attention, not silent success.
-- Normal saves (no withdrawal) are unchanged, including grant
-- suppression for duplicate edits. Receipt/fingerprint idempotency in
-- the wrapper layers is untouched: replaying the same request returns
-- the original response without re-running this body.
--
-- withdraw_survey_consent and the save grant path now take the same
-- per-person advisory transaction lock before reading the latest
-- ledger event, so withdraw-vs-save (and double-withdraw) order is
-- lock order instead of a race on the latest-row read (audit B6).
--
-- Residual: consent_captured_at is a collector-device claim, like the
-- agreed/method attestation itself. A collector who falsely claims a
-- fresh post-withdrawal capture is indistinguishable from a genuine
-- re-consent; what this closes is the accidental stale-queue
-- resurrection and legacy/missing-stamp resurrection. There is still
-- no offline withdrawal queue (withdrawal remains online-only).
--
-- Repo-only until the owner applies it hosted (supabase db push).
-- The deployed frontend degrades gracefully pre-push: the stamp is an
-- extra p_consent key the old server ignores, and the needs_attention
-- surfacing reads consent_withdrawn via survey_response_detail
-- (present since 00840). Real GPS/ID/money remain OFF.

create or replace function public.withdraw_survey_consent(p_response uuid,p_reason text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.survey_responses;org uuid;latest public.consent_ledger;
begin
 if p_reason is not null and length(trim(p_reason))>1000 then raise exception 'Reason too long';end if;
 select * into r from public.survey_responses where id=p_response;
 if not found then raise exception 'Response unavailable';end if;
 if not app_private.is_active() or not (app_private.can_manage_project(r.project_id) or r.collector_id=auth.uid()) then
  raise exception 'Project management or collector permission required';end if;
 select organization_id into org from public.survey_projects where id=r.project_id;
 -- 00940: serialize against save_survey_response_v21 grant insertion for
 -- the same person, so withdraw-vs-save order is lock order, not race.
 perform pg_advisory_xact_lock(hashtext('survey-consent:'||r.person_id::text));
 select * into latest from public.consent_ledger
  where subject_type='beneficiary' and subject_id=r.person_id and purpose='survey_participation'
  order by id desc limit 1;
 if not found then
  return jsonb_build_object('withdrawn',false,'reason','no_consent_recorded');
 end if;
 if latest.event_type='withdrawn' then
  return jsonb_build_object('withdrawn',true,'already_withdrawn',true,'consent_version',latest.consent_version);
 end if;
 insert into public.consent_ledger(subject_type,subject_id,organization_id,purpose,event_type,consent_version,capture_channel,actor_id,related_record_type,related_record_id,detail)
 values('beneficiary',r.person_id,org,'survey_participation','withdrawn',latest.consent_version,
   case when r.collector_id=auth.uid() and not app_private.can_manage_project(r.project_id) then 'survey_form' else 'admin_recorded' end,
   auth.uid(),'survey_response',r.id,
   jsonb_build_object('project_id',r.project_id,'reason',nullif(trim(coalesce(p_reason,'')),'')));
 insert into public.audit_events(actor_id,organization_id,action,detail)
 values(auth.uid(),org,'survey_consent_withdrawn',jsonb_build_object('id',r.id,'project',r.project_id));
 return jsonb_build_object('withdrawn',true,'already_withdrawn',false,'consent_version',latest.consent_version);
end;$$;
revoke all on function public.withdraw_survey_consent(uuid,text) from public,anon;
grant execute on function public.withdraw_survey_consent(uuid,text) to authenticated;


create or replace function app_private.save_survey_response_v21(p_id uuid,p_project uuid,p_person uuid,p_household uuid,p_name text,p_birth date,p_household_label text,p_answers jsonb,p_consent jsonb,p_submit boolean,p_version integer) returns uuid language plpgsql security definer set search_path='' as $$
 declare proj public.survey_projects;old public.survey_responses;questions jsonb;q jsonb;value jsonb;pid uuid;hid uuid;result uuid;born date;cons jsonb;captured_at timestamptz;latest_event text;latest_at timestamptz;withdrawal_stands boolean:=false;reconsent boolean:=false;
 begin
 select * into proj from public.survey_projects where id=p_project for update;
 if not app_private.can_collect(p_project) then raise exception 'Active assignment within project dates required';end if;
 if p_submit is null or p_answers is null or jsonb_typeof(p_answers)<>'object' or octet_length(p_answers::text)>100000 or p_consent is null or jsonb_typeof(p_consent)<>'object' or octet_length(p_consent::text)>5000 then raise exception 'Invalid answers or consent';end if;
 select t.questions into questions from public.survey_templates t where t.id=proj.template_id;
 perform app_private.validate_capture_answers(questions,p_answers,p_submit,p_project);
 -- Single-use: referenced captures must be unbound or bound to this response.
 if exists(select 1 from jsonb_each_text(p_answers) a
   join public.survey_capture_files f on f.id::text=a.value
   where f.bound_response_id is not null and f.bound_response_id is distinct from p_id)
 then raise exception 'Attachment is already bound to another response and cannot be reused';end if;
 if p_id is not null then
 select * into old from public.survey_responses where id=p_id and project_id=p_project and collector_id=auth.uid() for update;
 if not found or old.version is distinct from p_version or old.status not in ('draft','correction_required') then raise exception 'Response changed or locked. Reload.';end if;
 pid:=old.person_id;select birth_date into born from public.registry_persons where id=pid;
 else
 if p_version is distinct from 0 then raise exception 'New response requires version zero';end if;
 if p_person is not null then
 select id,household_id,birth_date into pid,hid,born from public.registry_persons where id=p_person and project_id=p_project and app_private.can_read_person(id);
 if not found then raise exception 'Person unavailable in this project';end if;
 else
 if p_name is null or length(trim(p_name)) not between 2 and 200 or (p_birth is not null and p_birth>(now() at time zone 'UTC')::date) then raise exception 'Person name and valid birth date required';end if;
 born:=p_birth;
 end if;
 end if;
 if pid is not null and exists(select 1 from jsonb_each_text(p_answers) a
   join public.survey_capture_files f on f.id::text=a.value
   where f.bound_person_id is not null and f.bound_person_id is distinct from pid)
 then raise exception 'Attachment is already bound to another person and cannot be reused';end if;
 if p_consent->'agreed' is distinct from 'true'::jsonb or coalesce(p_consent->>'method','') not in ('verbal','written') then raise exception 'Record informed consent before saving personal information';end if;
 if (born is null or born>((now() at time zone 'UTC')::date-interval '18 years')::date or exists(select 1 from jsonb_array_elements(questions) qq cross join lateral jsonb_array_elements(case when qq->>'type'='household' and jsonb_typeof(p_answers->(qq->>'id'))='array' then p_answers->(qq->>'id') else '[]'::jsonb end) mm where nullif(mm->>'birth_date','') is null or (mm->>'birth_date')::date>((now() at time zone 'UTC')::date-interval '18 years')::date)) and (length(trim(coalesce(p_consent->>'representative','')))<2 or length(trim(coalesce(p_consent->>'relationship','')))<2) then raise exception 'Guardian/representative and relationship required for minors or unknown age';end if;
 -- 00940 consent ordering (offline-sync audit B1): a form captured/queued
 -- BEFORE a withdrawal must not resurrect consent when it syncs after the
 -- withdrawal. The client stamps p_consent.consent_captured_at when the
 -- collector submits the form; queued args freeze that stamp. Only a
 -- capture strictly after the latest withdrawal (and not implausibly in
 -- the future) is an explicit fresh re-consent. Missing/invalid/legacy
 -- stamps never resurrect: the response is still saved, reviewers stay
 -- metadata-only/redacted (00840), approval stays blocked, and the save
 -- is audited as consent-withdrawn. Serialize per person against
 -- withdraw_survey_consent so the latest-event read cannot race it.
 begin captured_at:=(p_consent->>'consent_captured_at')::timestamptz;
 exception when others then captured_at:=null; end;
 if pid is not null then
  perform pg_advisory_xact_lock(hashtext('survey-consent:'||pid::text));
  select event_type,created_at into latest_event,latest_at from public.consent_ledger
   where subject_type='beneficiary' and subject_id=pid and purpose='survey_participation'
   order by id desc limit 1;
  if latest_event='withdrawn' then
   if captured_at is not null and captured_at>latest_at
      and captured_at<=now()+interval '5 minutes' then reconsent:=true;
   else withdrawal_stands:=true; end if;
  end if;
 end if;
 cons:=jsonb_build_object('agreed',true,'method',p_consent->>'method','representative',left(coalesce(p_consent->>'representative',''),200),'relationship',left(coalesce(p_consent->>'relationship',''),100),'consent_version',proj.consent_version,'notice',proj.consent_notice,'purpose',proj.purpose,'organization_id',proj.organization_id,'collector_id',auth.uid(),'recorded_at',now(),'consent_captured_at',captured_at,'consent_withdrawal_stands',withdrawal_stands);
 if p_id is null and pid is null then
 if p_household is not null then
 select id into hid from public.registry_households h where h.id=p_household and h.project_id=p_project and (app_private.can_review_survey(p_project) or exists(select 1 from public.registry_persons per where per.household_id=h.id and app_private.can_read_person(per.id)));
 if not found then raise exception 'Household unavailable in this project';end if;
 else
 if p_household_label is null or length(trim(p_household_label)) not between 2 and 200 then raise exception 'Household label required';end if;
 insert into public.registry_households(project_id,label,geography_id,created_by) values(p_project,trim(p_household_label),proj.geography_id,auth.uid()) returning id into hid;
 end if;
 insert into public.registry_persons(project_id,household_id,full_name,birth_date,created_by) values(p_project,hid,trim(p_name),born,auth.uid()) returning id into pid;
 end if;
 if p_id is null then
 insert into public.survey_responses(project_id,person_id,collector_id,answers,consent,status) values(p_project,pid,auth.uid(),p_answers,cons,case when p_submit then 'submitted' else 'draft' end) returning id into result;
 else
 result:=p_id;update public.survey_responses set answers=p_answers,consent=cons,status=case when p_submit then 'submitted' else 'draft' end,version=version+1,updated_at=now(),review_note='',reviewed_by=null,reviewed_at=null where id=p_id;
 end if;
 -- Bind referenced captures single-use to this response/person.
 update public.survey_capture_files f
   set bound_response_id=result,bound_person_id=pid,bound_at=coalesce(f.bound_at,now())
   where f.bound_response_id is null
     and exists(select 1 from jsonb_each_text(p_answers) a where a.value=f.id::text);
 if not withdrawal_stands and not exists(select 1 from public.consent_ledger cl where cl.subject_type='beneficiary' and cl.subject_id=pid and cl.purpose='survey_participation' and cl.event_type='granted' and cl.consent_version=proj.consent_version and cl.related_record_id=result
   and not exists(select 1 from public.consent_ledger w where w.subject_type='beneficiary' and w.subject_id=pid and w.purpose='survey_participation' and w.event_type='withdrawn' and w.id>cl.id)) then
  insert into public.consent_ledger(subject_type,subject_id,organization_id,purpose,event_type,consent_version,capture_channel,actor_id,related_record_type,related_record_id,detail)
  values('beneficiary',pid,proj.organization_id,'survey_participation','granted',proj.consent_version,'survey_form',auth.uid(),'survey_response',result,
   jsonb_build_object('project_id',p_project,'template_id',proj.template_id,'method',cons->>'method','guardian_recorded',length(coalesce(cons->>'representative',''))>=2,'governance_version',proj.governance_version,'submitted',p_submit,'consent_captured_at',captured_at,'reconsent_after_withdrawal',reconsent));
 end if;
 insert into public.audit_events(actor_id,organization_id,action,detail) values(auth.uid(),proj.organization_id,'survey_response_saved',jsonb_build_object('id',result,'project',p_project,'submitted',p_submit,'previous_version',p_version,'consent_withdrawn',withdrawal_stands,'reconsent_after_withdrawal',reconsent));
 if withdrawal_stands then
  insert into public.audit_events(actor_id,organization_id,action,detail) values(auth.uid(),proj.organization_id,'survey_save_consent_withdrawn',jsonb_build_object('id',result,'project',p_project,'submitted',p_submit,'consent_captured_at',captured_at,'withdrawn_at',latest_at,'grant_suppressed',true));
 end if;
 return result;
 end;$$;
