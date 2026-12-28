-- Assistance integrity (operations audit HIGH 1+2, owner-approved 2026-12-28).
-- 1. Legacy record_assistance is retired: new direct ledger entries are
--    refused and directed to the governed case -> assessed need ->
--    assistance request -> approval -> distribution plan -> delivery path.
--    An exact idempotent replay of a pre-existing entry still returns that
--    entry and creates nothing; any amount/date/category variation is a
--    new entry and is refused. Historical entries are preserved untouched.
-- 2. Double-distribution control beyond exact match:
--    - one active (approved, not yet delivered) request per assessed need;
--      a second approval needs an explicit override reason, stored on the
--      request and written to audit_events with the conflicting requests.
--    - duplicate evaluation blocks same-beneficiary, same-category support
--      delivered within a 30-day window (any amount/quantity/kind), and
--      same-need support within 30 days (any category), in addition to the
--      existing exact same-day and next-eligibility rules. The existing
--      authorized duplicate-override path (reason + NGO Admin/platform,
--      platform-only for protected cross-project conflicts) remains the
--      only way through a block, and stays audited on the delivery.
--    - intra-project same_person match decisions now count in duplicate
--      evaluation, not only merged canonical identities.
-- Real money stays OFF; separation of duties/budget remain 2.46 scope.

alter table public.assistance_requests
  add column need_override_reason text
    check(need_override_reason is null or length(need_override_reason) between 10 and 2000),
  add column need_override_by uuid references public.accounts(id),
  add column need_override_at timestamptz,
  add constraint assistance_requests_need_override_coherent check(
    (need_override_reason is null and need_override_by is null and need_override_at is null)
    or (need_override_reason is not null and need_override_by is not null and need_override_at is not null)
  );

create index assistance_requests_need_approved
  on public.assistance_requests(need_id,created_at,id)
  where status='approved';

-- 1. Retire the legacy direct-recording RPC.
create or replace function public.record_assistance(p_id uuid,p_person uuid,p_kind text,p_category text,p_program text,p_description text,p_amount numeric,p_quantity numeric,p_unit text,p_delivered date,p_funding text,p_evidence text,p_next date) returns uuid language plpgsql security definer set search_path='' as $$
declare person public.registry_persons;existing public.assistance_entries;
begin
 select * into person from public.registry_persons where id=p_person;
 if not found or not app_private.can_review_survey(person.project_id) then raise exception 'Assistance management permission required';end if;
 if p_id is null then raise exception 'Request ID required';end if;
 -- Exact replay of an entry recorded before retirement: return it and
 -- create nothing, so an uncertain pre-retirement save can still be
 -- reconciled. Any variation is a new direct entry and is refused below.
 select * into existing from public.assistance_entries where id=p_id;
 if found and existing.created_by=auth.uid() and existing.person_id=p_person
   and existing.kind is not distinct from p_kind and existing.category is not distinct from p_category
   and existing.program is not distinct from trim(p_program) and existing.description is not distinct from trim(p_description)
   and existing.amount_pkr is not distinct from p_amount and existing.quantity is not distinct from p_quantity
   and existing.unit is not distinct from nullif(trim(p_unit),'') and existing.delivered_on is not distinct from p_delivered
   and existing.funding_source is not distinct from trim(p_funding) and existing.evidence_reference is not distinct from trim(p_evidence)
   and existing.next_eligible_on is not distinct from p_next
 then return existing.id;end if;
 raise exception 'Direct assistance recording is retired. Record support through Beneficiary cases: open a case, link an assessed need, create and approve an assistance request, plan the distribution, then record delivery from the ready plan so approval and duplicate-support review are preserved.';
end;$$;

-- 2a. One active approved request per need, explicit override only.
-- The 5th argument is optional so pre-00920 clients keep working; the
-- override is only sent when the approver explicitly provides a reason.
drop function public.review_assistance_request(uuid,text,text,integer);
create function public.review_assistance_request(p_id uuid,p_decision text,p_note text,p_version integer,p_need_override_reason text default null)
returns void language plpgsql security definer set search_path='' as $$
declare
  r public.assistance_requests;c public.beneficiary_cases;n public.beneficiary_needs;
  decision text:=lower(trim(coalesce(p_decision,'')));
  override_reason text:=nullif(trim(coalesce(p_need_override_reason,'')),'');
  conflicts uuid[];
begin
  select * into r from public.assistance_requests where id=p_id;
  if not found then raise exception 'Assistance request not found';end if;
  if not (app_private.can_manage_surveys() or app_private.ngo_admin(r.organization_id)) then raise exception 'NGO Admin or POEM survey approval permission required';end if;
  select * into r from public.assistance_requests where id=p_id for update;
  if r.version is distinct from p_version then raise exception 'Assistance request changed. Reload before review.';end if;
  if r.status<>'submitted' then raise exception 'Only submitted assistance request can be reviewed';end if;
  if decision not in ('approve','reject') or p_note is null or length(trim(p_note)) not between 5 and 2000 then raise exception 'Approval/rejection decision and review note required';end if;
  select * into c from public.beneficiary_cases where id=r.case_id for update;
  if decision='approve' and c.status<>'open' then raise exception 'Beneficiary case must be open before approving assistance request';end if;
  if not exists(select 1 from public.organizations where id=r.organization_id and status='active') then raise exception 'Active NGO required for assistance request review';end if;
  -- Locking the need row serializes approvals for the same need, so two
  -- concurrent approvals cannot both pass the one-active check.
  select * into n from public.beneficiary_needs where id=r.need_id for update;
  if decision='approve' and (n.status not in ('open','in_progress','needs_review') or not exists(select 1 from public.beneficiary_case_needs l where l.case_id=r.case_id and l.need_id=r.need_id and l.active)) then raise exception 'Assessed need is no longer active in this beneficiary case';end if;

  conflicts:='{}'::uuid[];
  if decision='approve' then
    select coalesce(array_agg(o.id order by o.created_at,o.id),'{}'::uuid[]) into conflicts
    from public.assistance_requests o
    where o.need_id=r.need_id and o.id<>r.id and o.status='approved'
      and not exists(select 1 from public.assistance_distribution_deliveries d
                     where d.request_id=o.id and d.status='recorded');
    if cardinality(conflicts)>0 then
      if override_reason is null or length(override_reason) not between 10 and 2000 then
        raise exception 'Another approved assistance request already exists for this assessed need. Deliver or cancel it first, or provide an explicit second-request override reason (at least 10 characters) to approve another active request for the same need.';
      end if;
    else
      -- No conflict: an override reason records nothing, so do not store
      -- a false override on a routine approval.
      override_reason:=null;
    end if;
  else
    override_reason:=null;
  end if;

  update public.assistance_requests set status=case when decision='approve' then 'approved' else 'rejected' end,
    review_note=trim(p_note),reviewed_by=auth.uid(),reviewed_at=now(),last_reason=trim(p_note),version=version+1,updated_by=auth.uid(),updated_at=now(),
    need_override_reason=override_reason,
    need_override_by=case when override_reason is null then null else auth.uid() end,
    need_override_at=case when override_reason is null then null else now() end
  where id=p_id;

  if decision='approve' and n.status='open' then
    update public.beneficiary_needs set status='in_progress',version=version+1,last_reason='Assistance request approved: '||trim(p_note),updated_by=auth.uid(),updated_at=now() where id=n.id;
  end if;

  insert into public.notifications(user_id,title,body)
  values(r.created_by,'Assistance request reviewed',case when decision='approve' then 'Your beneficiary assistance request was approved for planning. This does not mean assistance has been delivered.' else 'Your beneficiary assistance request was rejected. Review the case notes for details.' end);
  insert into public.audit_events(actor_id,organization_id,action,detail)
  values(auth.uid(),r.organization_id,'assistance_request_reviewed',jsonb_build_object(
    'request',p_id,'case',r.case_id,'need',r.need_id,'decision',decision,'previous_version',p_version,
    'need_override_used',override_reason is not null,
    'need_override_reason',override_reason,
    'conflicting_approved_requests',to_jsonb(conflicts)
  ));
end;
$$;
revoke all on function public.review_assistance_request(uuid,text,text,integer,text) from public,anon,authenticated;
grant execute on function public.review_assistance_request(uuid,text,text,integer,text) to authenticated;

-- 2b. Duplicate evaluation: 30-day same-category and same-need windows,
-- same_person-linked records included, canonical rows locked so a
-- concurrent delivery for the same beneficiary serializes here.
create or replace function app_private.assistance_duplicate_evaluation(p_plan uuid,p_delivered date)
returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare p public.assistance_distribution_plans;r public.assistance_requests;cid uuid;result jsonb;
begin
  select * into p from public.assistance_distribution_plans where id=p_plan;
  if p.id is null then raise exception 'Distribution plan not found';end if;
  select * into r from public.assistance_requests where id=p.request_id;
  if r.id is null then raise exception 'Assistance request not found';end if;
  select canonical_person_id into cid from public.canonical_person_links where project_person_id=p.person_id;
  if cid is null then raise exception 'Canonical beneficiary identity required before duplicate-support review';end if;

  -- Serialize against concurrent deliveries for this canonical identity
  -- and for intra-project records confirmed to be the same person.
  perform cp.id from public.canonical_persons cp
  where cp.id=cid or cp.id in (
    select l.canonical_person_id from public.canonical_person_links l
    where l.project_person_id in (
      select case when d.person_a=p.person_id then d.person_b else d.person_a end
      from public.registry_match_decisions d
      where d.status='same_person' and (d.person_a=p.person_id or d.person_b=p.person_id)
    )
  )
  order by cp.id for update of cp;

  with candidates as (
    select
      a.id assistance_id,a.project_id,sp.organization_id,o.name organization_name,sp.title project_title,
      a.kind,a.category,a.program,a.description,a.amount_pkr,a.quantity,a.unit,a.delivered_on,a.next_eligible_on,
      app_private.can_manage_project(a.project_id) visible,
      (
        a.delivered_on=p_delivered and a.kind=r.kind and
        (
          (r.kind='cash' and a.amount_pkr is not distinct from r.requested_amount_pkr)
          or
          (r.kind in ('goods','service') and a.quantity is not distinct from r.requested_quantity and lower(coalesce(a.unit,''))=lower(coalesce(r.requested_unit,'')))
        )
      ) exact_same_day,
      (a.next_eligible_on is not null and p_delivered<a.next_eligible_on) eligibility_overlap,
      (a.category=r.category and a.delivered_on between (p_delivered-30) and (p_delivered+30)) same_category_window,
      (
        a.delivered_on between (p_delivered-30) and (p_delivered+30)
        and (
          exists(select 1 from public.assistance_distribution_deliveries d
                 where d.assistance_id=a.id and d.need_id=r.need_id and d.status='recorded')
          or exists(select 1 from public.need_assistance_links l
                    where l.assistance_id=a.id and l.need_id=r.need_id and l.active)
        )
      ) same_need_window,
      (a.delivered_on between (p_delivered-30) and (p_delivered+30)) recent_same_category
    from public.assistance_entries a
    join public.survey_projects sp on sp.id=a.project_id
    join public.organizations o on o.id=sp.organization_id
    where a.status='recorded'
      and (
        a.category=r.category
        or exists(select 1 from public.assistance_distribution_deliveries d
                  where d.assistance_id=a.id and d.need_id=r.need_id and d.status='recorded')
        or exists(select 1 from public.need_assistance_links l
                  where l.assistance_id=a.id and l.need_id=r.need_id and l.active)
      )
      and (
        exists(select 1 from public.canonical_person_links l
               where l.project_person_id=a.person_id and l.canonical_person_id=cid)
        or a.person_id in (
          select case when d.person_a=p.person_id then d.person_b else d.person_a end
          from public.registry_match_decisions d
          where d.status='same_person' and (d.person_a=p.person_id or d.person_b=p.person_id)
        )
      )
  ), classified as (
    select *, (exact_same_day or eligibility_overlap or same_category_window or same_need_window) blocking from candidates
  )
  select jsonb_build_object(
    'canonical_person_id',cid,
    'window_days',30,
    'blocking_count',count(*) filter(where blocking),
    'visible_blocking_count',count(*) filter(where blocking and visible),
    'protected_blocking_count',count(*) filter(where blocking and not visible),
    'recent_count',count(*) filter(where recent_same_category and (same_category_window or same_need_window)),
    'same_category_window_count',count(*) filter(where same_category_window),
    'same_need_window_count',count(*) filter(where same_need_window),
    'visible_matches',coalesce(jsonb_agg(jsonb_build_object(
      'assistance_id',assistance_id,
      'project_id',project_id,
      'organization_id',organization_id,
      'organization_name',organization_name,
      'project_title',project_title,
      'kind',kind,
      'category',category,
      'program',program,
      'description',description,
      'amount_pkr',amount_pkr,
      'quantity',quantity,
      'unit',unit,
      'delivered_on',delivered_on,
      'next_eligible_on',next_eligible_on,
      'exact_same_day',exact_same_day,
      'eligibility_overlap',eligibility_overlap,
      'same_category_window',same_category_window,
      'same_need_window',same_need_window,
      'recent_same_category',recent_same_category,
      'blocking',blocking
    ) order by delivered_on desc,assistance_id) filter(where visible and (blocking or recent_same_category)),'[]'::jsonb),
    'all_matches',coalesce(jsonb_agg(jsonb_build_object(
      'assistance_id',assistance_id,
      'project_id',project_id,
      'organization_id',organization_id,
      'organization_name',organization_name,
      'project_title',project_title,
      'kind',kind,
      'category',category,
      'program',program,
      'description',description,
      'amount_pkr',amount_pkr,
      'quantity',quantity,
      'unit',unit,
      'delivered_on',delivered_on,
      'next_eligible_on',next_eligible_on,
      'exact_same_day',exact_same_day,
      'eligibility_overlap',eligibility_overlap,
      'same_category_window',same_category_window,
      'same_need_window',same_need_window,
      'recent_same_category',recent_same_category,
      'blocking',blocking,
      'visible_to_actor',visible
    ) order by delivered_on desc,assistance_id) filter(where blocking or recent_same_category),'[]'::jsonb)
  ) into result
  from classified;

  return coalesce(result,jsonb_build_object(
    'canonical_person_id',cid,'window_days',30,'blocking_count',0,'visible_blocking_count',0,'protected_blocking_count',0,
    'recent_count',0,'same_category_window_count',0,'same_need_window_count',0,
    'visible_matches','[]'::jsonb,'all_matches','[]'::jsonb
  ));
end;
$$;

-- Preview surfaces the window and the approved amount/quantity being
-- committed, so the recorder can confirm the exact value before writing.
create or replace function public.assistance_duplicate_support_preview(p_plan uuid,p_delivered date)
returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare p public.assistance_distribution_plans;r public.assistance_requests;e jsonb;blocking integer;protected integer;can_override boolean;
begin
  select * into p from public.assistance_distribution_plans where id=p_plan;
  if p.id is null or not app_private.can_manage_project(p.project_id) then raise exception 'Assistance delivery permission required';end if;
  if p.status<>'ready' then raise exception 'Distribution plan must be ready before delivery review';end if;
  select * into r from public.assistance_requests where id=p.request_id;
  if r.id is null or r.status<>'approved' then raise exception 'Assistance request must remain approved before delivery';end if;
  if p_delivered is null or p_delivered<'1900-01-01'::date or p_delivered>(now() at time zone 'UTC')::date then raise exception 'Valid delivery date required';end if;

  e:=app_private.assistance_duplicate_evaluation(p.id,p_delivered);
  blocking:=coalesce((e->>'blocking_count')::integer,0);
  protected:=coalesce((e->>'protected_blocking_count')::integer,0);
  can_override:=app_private.can_manage_surveys() or (app_private.ngo_admin(p.organization_id) and protected=0);

  return jsonb_build_object(
    'plan_id',p.id,
    'request_id',p.request_id,
    'category',r.category,
    'kind',r.kind,
    'program',r.program,
    'requested_amount_pkr',r.requested_amount_pkr,
    'requested_quantity',r.requested_quantity,
    'requested_unit',r.requested_unit,
    'delivered_on',p_delivered,
    'window_days',coalesce((e->>'window_days')::integer,30),
    'blocking_count',blocking,
    'visible_blocking_count',coalesce((e->>'visible_blocking_count')::integer,0),
    'protected_blocking_count',protected,
    'recent_count',coalesce((e->>'recent_count')::integer,0),
    'same_category_window_count',coalesce((e->>'same_category_window_count')::integer,0),
    'same_need_window_count',coalesce((e->>'same_need_window_count')::integer,0),
    'visible_matches',coalesce(e->'visible_matches','[]'::jsonb),
    'poem_review_required',protected>0 and not app_private.can_manage_surveys(),
    'can_override',can_override,
    'override_required',blocking>0
  );
end;
$$;
