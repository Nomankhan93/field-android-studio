-- Operations redaction package (operations audit HIGH B-03 full-row
-- direct SELECT + MEDIUM B-06 case GPS D10a, owner-approved
-- 2026-12-28). Same pattern as survey redaction 00840 and profile
-- privacy 00900: sensitive columns are RPC-only (column-scoped
-- SELECT grants), page/detail reads are SECURITY DEFINER RPCs with
-- tier redaction by relationship, and exact identity/GPS reads are
-- audit-logged. Repo-only until owner db push; the frontend
-- degrades gracefully before that. Real GPS/ID/money OFF.
-- Consent/data_sharing wiring is an owner decision still pending
-- and is NOT changed here (survey_participation withdrawal
-- redaction of case GPS below is the B-06 fix, not new consent
-- purposes).
--
-- Tiers (app_private.operations_tier):
--   case_owner       active delegated case owner (assigned worker)
--   project_manager  project-manager staff of the row's project
--   org_admin        NGO admin of the row's organization
--   break_glass      platform role with an active 00830 break-glass
--                    session for the row's project (reason + expiry)
--   platform         super_admin/admin/survey_manager standing:
--                    operational metadata only, NO exact identity,
--                    sensitive free text or exact GPS
--   auditor          metadata only (counts/status/dates), never
--                    identity, free text or GPS
-- Exact tiers (first four) receive the fields their work needs;
-- every exact identity/GPS page or detail read writes an
-- audit_events row (action 'operations_sensitive_read').
-- Canonical-registry merge review and controlled-sharing summaries
-- keep their existing governed, read-audited RPCs; only their
-- direct-table columns are revoked here.

create function app_private.is_operations_auditor() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.accounts where id=auth.uid()
    and status='active' and platform_role='auditor');
$$;

create function app_private.operations_tier(
  p_project uuid, p_org uuid, p_case uuid default null
) returns text language sql stable security definer set search_path='' as $$
  select case
    when not app_private.is_active() then null
    when p_case is not null and app_private.case_delegate_active(p_case,auth.uid())
      then 'case_owner'
    when p_project is not null
      and app_private.project_staff_active(p_project,'project_manager')
      then 'project_manager'
    when coalesce(p_org,(select sp.organization_id from public.survey_projects sp
        where sp.id=p_project)) is not null
      and app_private.ngo_admin(coalesce(p_org,(select sp.organization_id
        from public.survey_projects sp where sp.id=p_project)))
      then 'org_admin'
    when p_project is not null and app_private.is_platform_gps_role()
      and app_private.break_glass_reason(p_project) is not null
      then 'break_glass'
    when app_private.can_manage_surveys() then 'platform'
    when app_private.is_operations_auditor() then 'auditor'
    else null end;
$$;

create function app_private.operations_exact_tier(p_tier text) returns boolean
language sql immutable set search_path='' as $$
  select p_tier in ('case_owner','project_manager','org_admin','break_glass');
$$;

-- Exact-relationship project access for direct-table RLS: project
-- manager staff or own-org admin. Platform standing access and the
-- auditor deliberately do not qualify for direct rows.
create function app_private.operations_project_exact(p_project uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select app_private.is_active() and p_project is not null and (
    app_private.project_staff_active(p_project,'project_manager')
    or exists(select 1 from public.survey_projects sp
      where sp.id=p_project and app_private.ngo_admin(sp.organization_id)));
$$;

create function app_private.log_operations_read(
  p_surface text, p_org uuid, p_project uuid, p_case uuid, p_person uuid,
  p_tier text, p_exact_rows integer, p_gps_rows integer default 0
) returns void language plpgsql security definer set search_path='' as $$
begin
  if coalesce(p_exact_rows,0)<=0 and coalesce(p_gps_rows,0)<=0 then return; end if;
  insert into public.audit_events(actor_id,organization_id,action,detail)
  values(auth.uid(),p_org,'operations_sensitive_read',jsonb_build_object(
    'surface',p_surface,'tier',p_tier,'project_id',p_project,
    'case_id',p_case,'person_id',p_person,
    'exact_identity_rows',coalesce(p_exact_rows,0),
    'exact_gps_rows',coalesce(p_gps_rows,0),
    'break_glass_reason',case when p_tier='break_glass'
      then app_private.break_glass_reason(p_project) end));
end;$$;

-- Recursive redaction of identity / sensitive free-text / exact-GPS
-- keys in an RPC payload. Keys stay present (null, or
-- {"redacted":true} for snapshots) so UI shapes do not change.
create function app_private.redact_operations_jsonb(p_value jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare
  result jsonb;
  k text;
  v jsonb;
begin
  if p_value is null then return null; end if;
  if jsonb_typeof(p_value)='object' then
    result:='{}'::jsonb;
    for k,v in select * from jsonb_each(p_value) loop
      result:=result||jsonb_build_object(k,case
        when k in ('identity_snapshot','need_snapshot','request_snapshot',
                   'snapshot','duplicate_snapshot','metadata','detail',
                   'answers','consent','creation_request')
          then '{"redacted":true}'::jsonb
        when k in ('birth_date','full_name','beneficiary_name','display_name',
                   'household_label','phone','title','summary','description',
                   'purpose','instructions','location_label','responsible_party',
                   'observations','beneficiary_feedback','closure_summary',
                   'closure_reason','last_reason','review_note',
                   'need_override_reason','link_reason','reason',
                   'evidence_reference','funding_source','void_reason',
                   'cancellation_reason','next_action','location_note',
                   'location_latitude','location_longitude','location_accuracy_m',
                   'latitude','longitude','accuracy_m','source_note','poem_note',
                   'revoke_reason','duplicate_override_reason','note')
          then 'null'::jsonb
        else app_private.redact_operations_jsonb(v) end);
    end loop;
    return result;
  elsif jsonb_typeof(p_value)='array' then
    select coalesce(jsonb_agg(app_private.redact_operations_jsonb(e) order by ord),
      '[]'::jsonb) into result
    from jsonb_array_elements(p_value) with ordinality as t(e,ord);
    return result;
  end if;
  return p_value;
end;$$;

-- Case follow-up exact GPS under the D10a model (00830): the worker
-- who recorded it, a D10a exact-GPS holder for the project
-- (project manager / org capability / platform break-glass), or an
-- area focal inside the case geography. Beneficiary
-- survey_participation withdrawal redacts for everyone (B-06).
create function app_private.case_followup_gps_visible(
  p_project uuid, p_person uuid, p_recorded_by uuid, p_geography uuid
) returns boolean language sql stable security definer set search_path='' as $$
  select app_private.is_active()
    and not app_private.survey_consent_withdrawn(p_person)
    and (p_recorded_by=auth.uid()
      or app_private.exact_gps_access_level(p_project) is not null
      or (app_private.project_staff_active(p_project,'area_focal_person')
        and app_private.can_review_project_area(p_project,p_geography)));
$$;

revoke all on function app_private.is_operations_auditor(),
  app_private.operations_tier(uuid,uuid,uuid),
  app_private.operations_exact_tier(text),
  app_private.operations_project_exact(uuid),
  app_private.log_operations_read(text,uuid,uuid,uuid,uuid,text,integer,integer),
  app_private.redact_operations_jsonb(jsonb),
  app_private.case_followup_gps_visible(uuid,uuid,uuid,uuid)
  from public,anon,authenticated;
-- RLS policies below call this helper as the invoking role.
grant execute on function app_private.operations_project_exact(uuid)
  to authenticated;

-- ------------------------------------------------------------------
-- Direct-table SELECT: sensitive columns revoked, safe list columns
-- remain. There is no beneficiary phone/address/ID column in this
-- schema (SECTION-B); identity is name/DOB/household/snapshots and
-- sensitive free text, exact GPS lives on follow-ups (already
-- RPC-only deny-all). full_name / household label / case title stay
-- granted as list fields but RLS below removes platform-standing
-- and auditor rows, so they are only readable inside an exact
-- relationship; RPC payloads redact them for platform/auditor.
-- ------------------------------------------------------------------
revoke all on public.registry_persons,public.registry_households,
  public.registry_person_revisions,public.registry_match_decisions,
  public.registry_match_revisions,public.assistance_entries,
  public.beneficiary_needs,public.need_revisions,
  public.need_assistance_links,public.need_link_revisions,
  public.beneficiary_cases,public.beneficiary_case_revisions,
  public.beneficiary_case_needs,public.beneficiary_case_need_revisions,
  public.assistance_requests,public.assistance_request_revisions,
  public.assistance_distribution_plans,
  public.assistance_distribution_plan_revisions,
  public.beneficiary_case_assignments,
  public.beneficiary_case_assignment_events,
  public.canonical_persons,public.canonical_person_links,
  public.canonical_person_revisions,public.canonical_match_decisions,
  public.canonical_match_revisions,public.canonical_merge_events,
  public.data_access_requests,public.data_access_grants,
  public.data_access_events,public.operational_tasks,
  public.operational_task_events
  from public,anon,authenticated;

grant select (id,registry_no,project_id,household_id,full_name,
  identity_status,created_by,created_at,version)
  on public.registry_persons to authenticated;
grant select (id,project_id,label,geography_id,created_by,created_at)
  on public.registry_households to authenticated;
grant select (person_id,version,actor_id,recorded_at)
  on public.registry_person_revisions to authenticated;
grant select (project_id,person_a,person_b,status,person_a_version,
  person_b_version,version,reviewed_by,reviewed_at)
  on public.registry_match_decisions to authenticated;
grant select (person_a,person_b,version,recorded_at)
  on public.registry_match_revisions to authenticated;
grant select (id,project_id,person_id,kind,category,program,amount_pkr,
  quantity,unit,delivered_on,next_eligible_on,created_by,created_at,
  status,version,voided_by,voided_at)
  on public.assistance_entries to authenticated;
grant select (id,project_id,person_id,source_response_id,
  source_response_version,category,priority,status,follow_up_on,version,
  created_by,created_at,updated_by,updated_at)
  on public.beneficiary_needs to authenticated;
grant select (need_id,version,recorded_at)
  on public.need_revisions to authenticated;
grant select (need_id,assistance_id,active,version,updated_by,updated_at,
  project_id,person_id)
  on public.need_assistance_links to authenticated;
grant select (need_id,assistance_id,version,recorded_at)
  on public.need_link_revisions to authenticated;
grant select (id,case_no,organization_id,project_id,person_id,
  source_response_id,source_response_version,geography_id,title,priority,
  status,follow_up_on,version,created_by,created_at,updated_by,updated_at,
  closed_by,closed_at,closure_category)
  on public.beneficiary_cases to authenticated;
grant select (case_id,version,actor_id,recorded_at)
  on public.beneficiary_case_revisions to authenticated;
grant select (case_id,need_id,active,version,created_by,created_at,
  updated_by,updated_at)
  on public.beneficiary_case_needs to authenticated;
grant select (case_id,need_id,version,recorded_at)
  on public.beneficiary_case_need_revisions to authenticated;
grant select (id,request_no,case_id,organization_id,project_id,person_id,
  need_id,kind,category,program,requested_amount_pkr,requested_quantity,
  requested_unit,urgency,desired_by,status,submitted_at,reviewed_by,
  reviewed_at,cancelled_by,cancelled_at,version,created_by,created_at,
  updated_by,updated_at,need_override_by,need_override_at)
  on public.assistance_requests to authenticated;
grant select (request_id,version,actor_id,recorded_at)
  on public.assistance_request_revisions to authenticated;
grant select (id,plan_no,request_id,case_id,organization_id,project_id,
  person_id,need_id,geography_id,request_version,distribution_mode,
  scheduled_start,scheduled_end,status,version,created_by,created_at,
  updated_by,updated_at,scheduled_by,scheduled_at,ready_by,ready_at,
  cancelled_by,cancelled_at)
  on public.assistance_distribution_plans to authenticated;
grant select (plan_id,version,actor_id,recorded_at)
  on public.assistance_distribution_plan_revisions to authenticated;
grant select (id,case_id,organization_id,project_id,geography_id,user_id,
  owner_role,status,assigned_by,assigned_at,ended_by,ended_at,version)
  on public.beneficiary_case_assignments to authenticated;
grant select (id,case_id,assignment_id,event_type,from_user_id,from_role,
  to_user_id,to_role,actor_id,recorded_at)
  on public.beneficiary_case_assignment_events to authenticated;
grant select (id,beneficiary_no,identity_status,merged_into,version,
  created_by,created_at,updated_at,review_required)
  on public.canonical_persons to authenticated;
grant select (project_person_id,project_id,canonical_person_id,linked_by,
  linked_at)
  on public.canonical_person_links to authenticated;
grant select (canonical_person_id,version,actor_id,recorded_at)
  on public.canonical_person_revisions to authenticated;
grant select (person_a,person_b,status,person_a_version,person_b_version,
  merge_event_id,version,reviewed_by,reviewed_at)
  on public.canonical_match_decisions to authenticated;
grant select (person_a,person_b,version,recorded_at)
  on public.canonical_match_revisions to authenticated;
grant select (id,primary_canonical_id,secondary_canonical_id,merged_by,
  merged_at,reverted,reverted_by,reverted_at)
  on public.canonical_merge_events to authenticated;
grant select (id,canonical_person_id,requesting_project_person_id,
  requesting_organization_id,source_organization_id,requested_fields,
  source_approved_fields,requested_expires_at,status,source_reviewed_by,
  source_reviewed_at,poem_reviewed_by,poem_reviewed_at,version,created_by,
  created_at,updated_at)
  on public.data_access_requests to authenticated;
grant select (id,request_id,canonical_person_id,canonical_version,
  grantee_organization_id,source_organization_id,fields,valid_from,
  expires_at,status,version,granted_by,granted_at,revoked_by,revoked_at)
  on public.data_access_grants to authenticated;
grant select (id,request_id,grant_id,actor_id,actor_organization_id,
  event_type,created_at)
  on public.data_access_events to authenticated;
grant select (id,task_type,source_kind,source_ref,source_page,
  organization_id,project_id,assigned_to,assigned_role,priority,status,
  due_at,escalation_level,created_by,completed_by,completed_at,version,
  created_at,updated_at)
  on public.operational_tasks to authenticated;
grant select (id,task_id,actor_id,action,created_at)
  on public.operational_task_events to authenticated;

-- Direct-row RLS: exact relationships only. Platform standing roles
-- and the auditor get no direct beneficiary rows (their surfaces
-- are the redacted/metadata RPCs below); collectors and area
-- focals keep their existing survey-side person/household access.
-- Delegated case owners use the audited delegated RPCs only.
grant execute on function app_private.case_delegate_active(uuid,uuid),
  app_private.project_staff_active(uuid,text),
  app_private.can_review_project_area(uuid,uuid) to authenticated;

drop policy person_read on public.registry_persons;
create policy person_read on public.registry_persons for select to authenticated using(
  app_private.operations_project_exact(project_id)
  or exists(select 1 from public.survey_responses r
    where r.person_id=public.registry_persons.id
      and (r.collector_id=auth.uid()
        or (app_private.project_staff_active(r.project_id,'area_focal_person')
          and app_private.can_review_project_area(r.project_id,r.collection_geography_id))))
);
drop policy household_read on public.registry_households;
create policy household_read on public.registry_households for select to authenticated using(
  app_private.operations_project_exact(project_id)
  or (app_private.project_staff_active(project_id,'area_focal_person')
    and app_private.can_review_project_area(project_id,geography_id))
  or exists(select 1 from public.registry_persons p
    where p.household_id=public.registry_households.id)
);
drop policy person_history_read on public.registry_person_revisions;
create policy person_history_read on public.registry_person_revisions
  for select to authenticated using(exists(
    select 1 from public.registry_persons p where p.id=person_id
      and app_private.operations_project_exact(p.project_id)));
drop policy match_read on public.registry_match_decisions;
create policy match_read on public.registry_match_decisions
  for select to authenticated using(app_private.operations_project_exact(project_id));
drop policy assistance_read on public.assistance_entries;
create policy assistance_read on public.assistance_entries
  for select to authenticated using(app_private.operations_project_exact(project_id));
drop policy need_read on public.beneficiary_needs;
create policy need_read on public.beneficiary_needs
  for select to authenticated using(app_private.operations_project_exact(project_id));
drop policy beneficiary_case_read on public.beneficiary_cases;
create policy beneficiary_case_read on public.beneficiary_cases
  for select to authenticated using(
    app_private.operations_project_exact(project_id));
drop policy beneficiary_case_revision_read on public.beneficiary_case_revisions;
create policy beneficiary_case_revision_read on public.beneficiary_case_revisions
  for select to authenticated using(exists(
    select 1 from public.beneficiary_cases c where c.id=case_id
      and app_private.operations_project_exact(c.project_id)));
drop policy beneficiary_case_need_read on public.beneficiary_case_needs;
create policy beneficiary_case_need_read on public.beneficiary_case_needs
  for select to authenticated using(exists(
    select 1 from public.beneficiary_cases c where c.id=case_id
      and app_private.operations_project_exact(c.project_id)));
drop policy beneficiary_case_need_revision_read on public.beneficiary_case_need_revisions;
create policy beneficiary_case_need_revision_read on public.beneficiary_case_need_revisions
  for select to authenticated using(exists(
    select 1 from public.beneficiary_cases c where c.id=case_id
      and app_private.operations_project_exact(c.project_id)));
drop policy assistance_request_read on public.assistance_requests;
create policy assistance_request_read on public.assistance_requests
  for select to authenticated using(app_private.operations_project_exact(project_id));
drop policy assistance_request_revision_read on public.assistance_request_revisions;
create policy assistance_request_revision_read on public.assistance_request_revisions
  for select to authenticated using(exists(
    select 1 from public.assistance_requests r where r.id=request_id
      and app_private.operations_project_exact(r.project_id)));
drop policy assistance_distribution_plan_read on public.assistance_distribution_plans;
create policy assistance_distribution_plan_read on public.assistance_distribution_plans
  for select to authenticated using(app_private.operations_project_exact(project_id));
drop policy assistance_distribution_plan_revision_read on public.assistance_distribution_plan_revisions;
create policy assistance_distribution_plan_revision_read on public.assistance_distribution_plan_revisions
  for select to authenticated using(exists(
    select 1 from public.assistance_distribution_plans p where p.id=plan_id
      and app_private.operations_project_exact(p.project_id)));
drop policy beneficiary_case_assignments_read on public.beneficiary_case_assignments;
create policy beneficiary_case_assignments_read on public.beneficiary_case_assignments
  for select to authenticated using(
    user_id=auth.uid() or app_private.operations_project_exact(project_id));
drop policy beneficiary_case_assignment_events_read on public.beneficiary_case_assignment_events;
create policy beneficiary_case_assignment_events_read on public.beneficiary_case_assignment_events
  for select to authenticated using(exists(
    select 1 from public.beneficiary_cases c where c.id=case_id
      and app_private.operations_project_exact(c.project_id)));

-- ------------------------------------------------------------------
-- Page/detail RPC tier redaction. Existing definer RPCs keep their
-- authorization and payload shape; they are renamed into
-- app_private (execute revoked) and wrapped by same-signature
-- public functions that redact per-row by tier, add
-- access_tier/redacted/withheld_fields, and audit-log exact reads.
-- ------------------------------------------------------------------
create function app_private.operations_page_redact(
  p_result jsonb, p_surface text, p_force_tier text default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  rows_in jsonb:=coalesce(p_result->'rows','[]'::jsonb);
  rows_out jsonb:='[]'::jsonb;
  row_value jsonb;
  tier text;
  exact_rows integer:=0;
  redacted_rows integer:=0;
  tiers text[]:='{}';
  first_org uuid;
  first_project uuid;
begin
  for row_value in select * from jsonb_array_elements(rows_in) loop
    tier:=coalesce(p_force_tier,app_private.operations_tier(
      nullif(row_value->>'project_id','')::uuid,
      nullif(row_value->>'organization_id','')::uuid,
      nullif(row_value->>'case_id','')::uuid));
    if tier is not null and not (tier=any(tiers)) then tiers:=tiers||tier; end if;
    if app_private.operations_exact_tier(tier) then
      exact_rows:=exact_rows+1;
      first_org:=coalesce(first_org,nullif(row_value->>'organization_id','')::uuid);
      first_project:=coalesce(first_project,nullif(row_value->>'project_id','')::uuid);
      rows_out:=rows_out||jsonb_build_array(row_value);
    else
      redacted_rows:=redacted_rows+1;
      rows_out:=rows_out||jsonb_build_array(
        app_private.redact_operations_jsonb(row_value));
    end if;
  end loop;
  perform app_private.log_operations_read(p_surface,first_org,first_project,
    null,null,case when cardinality(tiers)=1 then tiers[1] else 'mixed' end,
    exact_rows);
  return p_result||jsonb_build_object(
    'rows',rows_out,
    'access_tier',case when cardinality(tiers)=1 then tiers[1]
      when cardinality(tiers)=0 then null else 'mixed' end,
    'redacted',redacted_rows>0,
    'withheld_fields',case when redacted_rows>0
      then '["identity","birth_date","identity_snapshot","sensitive_free_text","exact_gps"]'::jsonb
      else '[]'::jsonb end);
end;$$;
revoke all on function app_private.operations_page_redact(jsonb,text,text)
  from public,anon,authenticated;

-- Auditor metadata-only queue constructors (no identity/free text).
create function app_private.operations_auditor_case_queue(
  p_organization uuid,p_project uuid,p_status text,p_priority text,p_limit integer
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare lim integer:=least(greatest(coalesce(p_limit,100),1),200); result jsonb;
begin
  if p_status is not null and p_status not in ('open','on_hold','closed') then
    raise exception 'Valid case status filter required'; end if;
  if p_priority is not null and p_priority not in ('low','medium','high') then
    raise exception 'Valid case priority filter required'; end if;
  with visible as (
    select c.* from public.beneficiary_cases c
    where (p_organization is null or c.organization_id=p_organization)
      and (p_project is null or c.project_id=p_project)
      and (p_status is null or c.status=p_status)
      and (p_priority is null or c.priority=p_priority)
  ), limited as (select * from visible order by updated_at desc,id limit lim)
  select jsonb_build_object(
    'rows',coalesce((select jsonb_agg(jsonb_build_object(
      'id',c.id,'case_no',c.case_no,'organization_id',c.organization_id,
      'project_id',c.project_id,'person_id',null,'beneficiary_name',null,
      'registry_no',null,'title',null,'summary',null,'priority',c.priority,
      'status',c.status,'follow_up_on',c.follow_up_on,'version',c.version,
      'updated_at',c.updated_at,
      'active_needs',(select count(*) from public.beneficiary_case_needs l
        where l.case_id=c.id and l.active),
      'draft_requests',(select count(*) from public.assistance_requests r
        where r.case_id=c.id and r.status='draft'),
      'submitted_requests',(select count(*) from public.assistance_requests r
        where r.case_id=c.id and r.status='submitted'),
      'approved_requests',(select count(*) from public.assistance_requests r
        where r.case_id=c.id and r.status='approved')
    ) order by c.updated_at desc,c.id) from limited c),'[]'::jsonb),
    'summary',jsonb_build_object(
      'total',(select count(*) from visible),
      'open',(select count(*) from visible where status='open'),
      'on_hold',(select count(*) from visible where status='on_hold'),
      'closed',(select count(*) from visible where status='closed')),
    'limit',lim,'access_tier','auditor','redacted',true,
    'withheld_fields','["identity","birth_date","identity_snapshot","sensitive_free_text","exact_gps"]'::jsonb
  ) into result;
  return result;
end;$$;
revoke all on function app_private.operations_auditor_case_queue(uuid,uuid,text,text,integer)
  from public,anon,authenticated;

alter function public.beneficiary_case_queue(uuid,uuid,text,text,integer)
  set schema app_private;
alter function app_private.beneficiary_case_queue(uuid,uuid,text,text,integer)
  rename to beneficiary_case_queue_00930_inner;
revoke all on function app_private.beneficiary_case_queue_00930_inner(uuid,uuid,text,text,integer)
  from public,anon,authenticated;
create function public.beneficiary_case_queue(
  p_organization uuid default null,p_project uuid default null,
  p_status text default null,p_priority text default null,
  p_limit integer default 100
) returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if app_private.is_operations_auditor() then
    return app_private.operations_auditor_case_queue(
      p_organization,p_project,p_status,p_priority,p_limit);
  end if;
  return app_private.operations_page_redact(
    app_private.beneficiary_case_queue_00930_inner(
      p_organization,p_project,p_status,p_priority,p_limit),
    'beneficiary_case_queue');
end;$$;

alter function public.assistance_distribution_plan_queue(uuid,uuid,text,integer)
  set schema app_private;
alter function app_private.assistance_distribution_plan_queue(uuid,uuid,text,integer)
  rename to assistance_distribution_plan_queue_00930_inner;
revoke all on function app_private.assistance_distribution_plan_queue_00930_inner(uuid,uuid,text,integer)
  from public,anon,authenticated;
create function public.assistance_distribution_plan_queue(
  p_organization uuid default null,p_project uuid default null,
  p_status text default null,p_limit integer default 100
) returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; lim integer:=least(greatest(coalesce(p_limit,100),1),200);
begin
  if app_private.is_operations_auditor() then
    if p_status is not null and p_status not in ('draft','scheduled','ready','cancelled') then
      raise exception 'Valid distribution-plan status filter required'; end if;
    select jsonb_build_object(
      'rows',coalesce((select jsonb_agg(jsonb_build_object(
        'id',p.id,'plan_no',p.plan_no,'request_id',p.request_id,'case_id',p.case_id,
        'organization_id',p.organization_id,'project_id',p.project_id,
        'person_id',null,'beneficiary_name',null,'registry_no',null,
        'distribution_mode',p.distribution_mode,'location_label',null,
        'responsible_party',null,'scheduled_start',p.scheduled_start,
        'scheduled_end',p.scheduled_end,'status',p.status,'version',p.version,
        'updated_at',p.updated_at) order by p.updated_at desc,p.id)
        from (select * from public.assistance_distribution_plans
          where (p_organization is null or organization_id=p_organization)
            and (p_project is null or project_id=p_project)
            and (p_status is null or status=p_status)
          order by updated_at desc,id limit lim) p),'[]'::jsonb),
      'summary',jsonb_build_object('total',(select count(*)
        from public.assistance_distribution_plans
        where (p_organization is null or organization_id=p_organization)
          and (p_project is null or project_id=p_project))),
      'limit',lim,'access_tier','auditor','redacted',true,
      'withheld_fields','["identity","sensitive_free_text"]'::jsonb) into result;
    return result;
  end if;
  return app_private.operations_page_redact(
    app_private.assistance_distribution_plan_queue_00930_inner(
      p_organization,p_project,p_status,p_limit),
    'assistance_distribution_plan_queue');
end;$$;

alter function public.beneficiary_case_followup_queue(uuid,uuid,text,text,date,date,integer)
  set schema app_private;
alter function app_private.beneficiary_case_followup_queue(uuid,uuid,text,text,date,date,integer)
  rename to beneficiary_case_followup_queue_00930_inner;
revoke all on function app_private.beneficiary_case_followup_queue_00930_inner(uuid,uuid,text,text,date,date,integer)
  from public,anon,authenticated;
create function public.beneficiary_case_followup_queue(
  p_organization uuid default null,p_project uuid default null,
  p_status text default null,p_type text default null,
  p_due_from date default null,p_due_to date default null,
  p_limit integer default 100
) returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; lim integer:=least(greatest(coalesce(p_limit,100),1),200);
begin
  if app_private.is_operations_auditor() then
    select jsonb_build_object(
      'rows',coalesce((select jsonb_agg(jsonb_build_object(
        'id',f.id,'case_id',f.case_id,'organization_id',f.organization_id,
        'project_id',f.project_id,'person_id',null,'beneficiary_name',null,
        'registry_no',null,'followup_type',f.followup_type,'due_on',f.due_on,
        'status',f.status,'outcome_status',f.outcome_status,
        'next_follow_up_on',f.next_follow_up_on,'next_action',null,
        'version',f.version,'updated_at',f.updated_at)
        order by f.due_on,f.id)
        from (select * from public.beneficiary_case_followups
          where (p_organization is null or organization_id=p_organization)
            and (p_project is null or project_id=p_project)
            and (p_status is null or status=p_status)
            and (p_type is null or followup_type=p_type)
            and (p_due_from is null or due_on>=p_due_from)
            and (p_due_to is null or due_on<=p_due_to)
          order by due_on,id limit lim) f),'[]'::jsonb),
      'summary',jsonb_build_object(
        'scheduled',(select count(*) from public.beneficiary_case_followups
          where status='scheduled'
            and (p_organization is null or organization_id=p_organization)
            and (p_project is null or project_id=p_project)),
        'completed',(select count(*) from public.beneficiary_case_followups
          where status='completed'
            and (p_organization is null or organization_id=p_organization)
            and (p_project is null or project_id=p_project)),
        'cancelled',(select count(*) from public.beneficiary_case_followups
          where status='cancelled'
            and (p_organization is null or organization_id=p_organization)
            and (p_project is null or project_id=p_project))),
      'utc_today',(now() at time zone 'UTC')::date,'limit',lim,
      'access_tier','auditor','redacted',true,
      'withheld_fields','["identity","sensitive_free_text","exact_gps"]'::jsonb)
      into result;
    return result;
  end if;
  return app_private.operations_page_redact(
    app_private.beneficiary_case_followup_queue_00930_inner(
      p_organization,p_project,p_status,p_type,p_due_from,p_due_to,p_limit),
    'beneficiary_case_followup_queue');
end;$$;

alter function public.assistance_ledger(uuid,uuid,text,text,date,date,integer)
  set schema app_private;
alter function app_private.assistance_ledger(uuid,uuid,text,text,date,date,integer)
  rename to assistance_ledger_00930_inner;
revoke all on function app_private.assistance_ledger_00930_inner(uuid,uuid,text,text,date,date,integer)
  from public,anon,authenticated;
create function public.assistance_ledger(
  p_organization uuid default null,p_project uuid default null,
  p_status text default null,p_category text default null,
  p_from date default null,p_to date default null,p_limit integer default 100
) returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; lim integer:=least(greatest(coalesce(p_limit,100),1),200);
begin
  if app_private.is_operations_auditor() then
    select jsonb_build_object(
      'rows',coalesce((select jsonb_agg(jsonb_build_object(
        'id',a.id,'project_id',a.project_id,'person_id',null,
        'beneficiary_name',null,'registry_no',null,'kind',a.kind,
        'category',a.category,'program',a.program,'description',null,
        'amount_pkr',a.amount_pkr,'quantity',a.quantity,'unit',a.unit,
        'delivered_on',a.delivered_on,'funding_source',null,
        'evidence_reference',null,'next_eligible_on',a.next_eligible_on,
        'status',a.status,'version',a.version,'created_at',a.created_at,
        'void_reason',null,'voided_at',a.voided_at)
        order by a.delivered_on desc,a.id)
        from (select ae.* from public.assistance_entries ae
          join public.survey_projects sp on sp.id=ae.project_id
          where (p_organization is null or sp.organization_id=p_organization)
            and (p_project is null or ae.project_id=p_project)
            and (p_status is null or ae.status=p_status)
            and (p_category is null or ae.category=p_category)
            and (p_from is null or ae.delivered_on>=p_from)
            and (p_to is null or ae.delivered_on<=p_to)
          order by ae.delivered_on desc,ae.id limit lim) a),'[]'::jsonb),
      'summary',jsonb_build_object('total',(select count(*)
        from public.assistance_entries ae
        join public.survey_projects sp on sp.id=ae.project_id
        where (p_organization is null or sp.organization_id=p_organization)
          and (p_project is null or ae.project_id=p_project))),
      'limit',lim,'access_tier','auditor','redacted',true,
      'withheld_fields','["identity","sensitive_free_text"]'::jsonb) into result;
    return result;
  end if;
  return app_private.operations_page_redact(
    app_private.assistance_ledger_00930_inner(
      p_organization,p_project,p_status,p_category,p_from,p_to,p_limit),
    'assistance_ledger');
end;$$;

alter function public.beneficiary_case_detail(uuid) set schema app_private;
alter function app_private.beneficiary_case_detail(uuid)
  rename to beneficiary_case_detail_00930_inner;
revoke all on function app_private.beneficiary_case_detail_00930_inner(uuid)
  from public,anon,authenticated;
create function public.beneficiary_case_detail(p_case uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.beneficiary_cases; tier text; result jsonb;
begin
  select * into c from public.beneficiary_cases where id=p_case;
  if not found then raise exception 'Beneficiary case management permission required'; end if;
  tier:=app_private.operations_tier(c.project_id,c.organization_id,c.id);
  if tier='auditor' then
    return jsonb_build_object(
      'case',jsonb_build_object('id',c.id,'case_no',c.case_no,
        'organization_id',c.organization_id,'project_id',c.project_id,
        'person_id',null,'title',null,'summary',null,'priority',c.priority,
        'status',c.status,'follow_up_on',c.follow_up_on,'version',c.version,
        'created_at',c.created_at,'updated_at',c.updated_at,
        'closed_at',c.closed_at,'closure_category',c.closure_category,
        'closure_reason',null,'closure_summary',null,
        'identity_snapshot','{"redacted":true}'::jsonb),
      'person',null,
      'project',(select jsonb_build_object('id',p.id,'title',p.title,
        'status',p.status,'organization_id',p.organization_id)
        from public.survey_projects p where p.id=c.project_id),
      'organization',(select jsonb_build_object('id',o.id,'name',o.name,
        'status',o.status) from public.organizations o where o.id=c.organization_id),
      'source_response',null,'needs','[]'::jsonb,'available_needs','[]'::jsonb,
      'requests','[]'::jsonb,'distribution_plans','[]'::jsonb,
      'deliveries','[]'::jsonb,'followups','[]'::jsonb,
      'case_history','[]'::jsonb,'lifecycle_history','[]'::jsonb,
      'counts',jsonb_build_object(
        'needs',(select count(*) from public.beneficiary_case_needs l
          where l.case_id=c.id and l.active),
        'requests',(select count(*) from public.assistance_requests r
          where r.case_id=c.id),
        'distribution_plans',(select count(*)
          from public.assistance_distribution_plans p where p.case_id=c.id),
        'followups',(select count(*) from public.beneficiary_case_followups f
          where f.case_id=c.id)),
      'closure_eligibility',null,'can_approve_requests',false,
      'access_tier','auditor','redacted',true,
      'withheld_fields','["identity","birth_date","identity_snapshot","sensitive_free_text","exact_gps"]'::jsonb);
  end if;
  result:=app_private.beneficiary_case_detail_00930_inner(p_case);
  if app_private.operations_exact_tier(tier) then
    perform app_private.log_operations_read('beneficiary_case_detail',
      c.organization_id,c.project_id,c.id,c.person_id,tier,1);
    return result||jsonb_build_object('access_tier',tier,'redacted',false,
      'withheld_fields','[]'::jsonb);
  end if;
  result:=app_private.redact_operations_jsonb(result);
  -- Project/organization names are operational metadata, not
  -- beneficiary identity; restore them after generic redaction.
  result:=jsonb_set(result,'{project,title}',
    to_jsonb((select p.title from public.survey_projects p where p.id=c.project_id)));
  return result||jsonb_build_object('access_tier',tier,'redacted',true,
    'withheld_fields','["identity","birth_date","identity_snapshot","sensitive_free_text","exact_gps"]'::jsonb);
end;$$;

alter function public.beneficiary_case_ownership_detail(uuid) set schema app_private;
alter function app_private.beneficiary_case_ownership_detail(uuid)
  rename to beneficiary_case_ownership_detail_00930_inner;
revoke all on function app_private.beneficiary_case_ownership_detail_00930_inner(uuid)
  from public,anon,authenticated;
create function public.beneficiary_case_ownership_detail(p_case uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.beneficiary_cases; tier text; result jsonb;
begin
  select * into c from public.beneficiary_cases where id=p_case;
  if not found then raise exception 'Beneficiary case management permission required'; end if;
  tier:=app_private.operations_tier(c.project_id,c.organization_id,c.id);
  if tier='auditor' then
    return jsonb_build_object('current_assignment',null,'history','[]'::jsonb,
      'candidates','[]'::jsonb,'access_tier','auditor','redacted',true,
      'withheld_fields','["sensitive_free_text"]'::jsonb);
  end if;
  result:=app_private.beneficiary_case_ownership_detail_00930_inner(p_case);
  if app_private.operations_exact_tier(tier) then
    return result||jsonb_build_object('access_tier',tier,'redacted',false,
      'withheld_fields','[]'::jsonb);
  end if;
  -- Staff names stay (assignment management); free-text reasons go.
  return app_private.redact_operations_jsonb(result)
    ||jsonb_build_object('access_tier',tier,'redacted',true,
      'withheld_fields','["sensitive_free_text"]'::jsonb);
end;$$;

alter function public.beneficiary_case_intake_options(uuid,uuid,uuid)
  set schema app_private;
alter function app_private.beneficiary_case_intake_options(uuid,uuid,uuid)
  rename to beneficiary_case_intake_options_00930_inner;
revoke all on function app_private.beneficiary_case_intake_options_00930_inner(uuid,uuid,uuid)
  from public,anon,authenticated;
create function public.beneficiary_case_intake_options(
  p_organization uuid default null,p_project uuid default null,
  p_person uuid default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; tier text; org uuid; people_count integer;
begin
  if app_private.is_operations_auditor() then
    return jsonb_build_object('projects','[]'::jsonb,'people','[]'::jsonb,
      'responses','[]'::jsonb,'needs','[]'::jsonb,'access_tier','auditor',
      'redacted',true,
      'withheld_fields','["identity","birth_date","sensitive_free_text"]'::jsonb);
  end if;
  result:=app_private.beneficiary_case_intake_options_00930_inner(
    p_organization,p_project,p_person);
  if p_project is null then
    return result||jsonb_build_object(
      'access_tier',app_private.operations_tier(null,p_organization),
      'redacted',false,'withheld_fields','[]'::jsonb);
  end if;
  select organization_id into org from public.survey_projects where id=p_project;
  tier:=app_private.operations_tier(p_project,org);
  if app_private.operations_exact_tier(tier) then
    people_count:=jsonb_array_length(coalesce(result->'people','[]'::jsonb));
    perform app_private.log_operations_read('beneficiary_case_intake_options',
      org,p_project,null,p_person,tier,people_count);
    return result||jsonb_build_object('access_tier',tier,'redacted',false,
      'withheld_fields','[]'::jsonb);
  end if;
  result:=result||jsonb_build_object(
    'people',app_private.redact_operations_jsonb(result->'people'),
    'responses',app_private.redact_operations_jsonb(result->'responses'),
    'needs',app_private.redact_operations_jsonb(result->'needs'),
    'access_tier',tier,'redacted',true,
    'withheld_fields','["identity","birth_date","sensitive_free_text"]'::jsonb);
  return result;
end;$$;

-- Delegated surfaces: the case owner keeps needed identity/free
-- text (audited), but exact follow-up GPS now follows D10a (B-06):
-- recorder, D10a holder, or area focal in geography; beneficiary
-- survey-consent withdrawal redacts coordinates for everyone.
create function app_private.operations_gate_followup_gps(
  p_rows jsonb, p_surface text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  rows_out jsonb:='[]'::jsonb;
  row_value jsonb;
  geo uuid;
  visible boolean;
  exact_gps integer:=0;
  redacted_gps integer:=0;
  first_org uuid;
  first_project uuid;
  first_case uuid;
begin
  for row_value in select * from jsonb_array_elements(coalesce(p_rows,'[]'::jsonb)) loop
    if row_value->>'location_latitude' is not null then
      select c.geography_id into geo from public.beneficiary_cases c
        where c.id=nullif(row_value->>'case_id','')::uuid;
      visible:=app_private.case_followup_gps_visible(
        nullif(row_value->>'project_id','')::uuid,
        nullif(row_value->>'person_id','')::uuid,
        nullif(row_value->>'location_recorded_by','')::uuid,geo);
      if visible then
        exact_gps:=exact_gps+1;
        first_org:=coalesce(first_org,
          nullif(row_value->>'organization_id','')::uuid);
        first_project:=coalesce(first_project,
          nullif(row_value->>'project_id','')::uuid);
        first_case:=coalesce(first_case,
          nullif(row_value->>'case_id','')::uuid);
        row_value:=row_value||jsonb_build_object('gps_redacted',false);
      else
        redacted_gps:=redacted_gps+1;
        row_value:=row_value||jsonb_build_object(
          'location_latitude',null,'location_longitude',null,
          'location_accuracy_m',null,'location_note',null,
          'gps_redacted',true);
      end if;
    else
      row_value:=row_value||jsonb_build_object('gps_redacted',
        row_value->>'location_permission_state' is not null);
    end if;
    rows_out:=rows_out||jsonb_build_array(row_value);
  end loop;
  perform app_private.log_operations_read(p_surface,first_org,first_project,
    first_case,null,'case_owner',0,exact_gps);
  return jsonb_build_object('rows',rows_out,'exact_gps_rows',exact_gps,
    'redacted_gps_rows',redacted_gps);
end;$$;
revoke all on function app_private.operations_gate_followup_gps(jsonb,text)
  from public,anon,authenticated;

alter function public.my_delegated_case_queue(text,uuid,integer)
  set schema app_private;
alter function app_private.my_delegated_case_queue(text,uuid,integer)
  rename to my_delegated_case_queue_00930_inner;
revoke all on function app_private.my_delegated_case_queue_00930_inner(text,uuid,integer)
  from public,anon,authenticated;
create function public.my_delegated_case_queue(
  p_view text default 'all',p_project uuid default null,
  p_limit integer default 100
) returns jsonb language plpgsql security definer set search_path='' as $$
begin
  return app_private.operations_page_redact(
    app_private.my_delegated_case_queue_00930_inner(p_view,p_project,p_limit),
    'my_delegated_case_queue','case_owner');
end;$$;

alter function public.my_delegated_followup_queue(text,uuid,integer)
  set schema app_private;
alter function app_private.my_delegated_followup_queue(text,uuid,integer)
  rename to my_delegated_followup_queue_00930_inner;
revoke all on function app_private.my_delegated_followup_queue_00930_inner(text,uuid,integer)
  from public,anon,authenticated;
create function public.my_delegated_followup_queue(
  p_view text default 'scheduled',p_project uuid default null,
  p_limit integer default 100
) returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; gated jsonb;
begin
  result:=app_private.operations_page_redact(
    app_private.my_delegated_followup_queue_00930_inner(p_view,p_project,p_limit),
    'my_delegated_followup_queue','case_owner');
  gated:=app_private.operations_gate_followup_gps(
    result->'rows','my_delegated_followup_queue');
  return result||jsonb_build_object('rows',gated->'rows',
    'gps_redacted',(gated->>'redacted_gps_rows')::integer>0);
end;$$;

alter function public.my_delegated_case_detail(uuid) set schema app_private;
alter function app_private.my_delegated_case_detail(uuid)
  rename to my_delegated_case_detail_00930_inner;
revoke all on function app_private.my_delegated_case_detail_00930_inner(uuid)
  from public,anon,authenticated;
create function public.my_delegated_case_detail(p_case uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.beneficiary_cases; result jsonb; gated jsonb; followups jsonb;
begin
  result:=app_private.my_delegated_case_detail_00930_inner(p_case);
  select * into c from public.beneficiary_cases where id=p_case;
  perform app_private.log_operations_read('my_delegated_case_detail',
    c.organization_id,c.project_id,c.id,c.person_id,'case_owner',1);
  -- Inner followups omit project/person/org keys; enrich for the
  -- GPS gate, then strip the enrichment back out.
  select coalesce(jsonb_agg(f||jsonb_build_object(
      'case_id',c.id,'project_id',c.project_id,'person_id',c.person_id,
      'organization_id',c.organization_id) order by ord),'[]'::jsonb)
    into followups
  from jsonb_array_elements(coalesce(result->'followups','[]'::jsonb))
    with ordinality as t(f,ord);
  gated:=app_private.operations_gate_followup_gps(
    followups,'my_delegated_case_detail');
  select coalesce(jsonb_agg(f-'case_id'-'project_id'-'person_id'
      -'organization_id' order by ord),'[]'::jsonb) into followups
  from jsonb_array_elements(gated->'rows') with ordinality as t(f,ord);
  return result||jsonb_build_object('followups',followups,
    'access_tier','case_owner','redacted',false,
    'gps_redacted',(gated->>'redacted_gps_rows')::integer>0,
    'withheld_fields',case when (gated->>'redacted_gps_rows')::integer>0
      then '["exact_gps"]'::jsonb else '[]'::jsonb end);
end;$$;

-- Map follow-up layer: beneficiary survey-consent withdrawal now
-- redacts case-visit coordinates (B-06; the inner layer carried
-- person_id=null so withdrawal never applied). D10a exact-access
-- and read audit inside the inner RPC are unchanged.
alter function public.field_operations_map_page(uuid,date,date,uuid,uuid,text,text,text[],boolean,timestamptz,text,integer)
  set schema app_private;
alter function app_private.field_operations_map_page(uuid,date,date,uuid,uuid,text,text,text[],boolean,timestamptz,text,integer)
  rename to field_operations_map_page_00930_inner;
revoke all on function app_private.field_operations_map_page_00930_inner(uuid,date,date,uuid,uuid,text,text,text[],boolean,timestamptz,text,integer)
  from public,anon,authenticated;
create function public.field_operations_map_page(
  p_project uuid default null,p_from date default null,p_to date default null,
  p_worker uuid default null,p_geography uuid default null,
  p_status text default null,p_quality text default null,
  p_layers text[] default null,p_review_only boolean default false,
  p_cursor_at timestamptz default null,p_cursor_id text default null,
  p_page_size integer default 150
) returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; rows_out jsonb:='[]'::jsonb; row_value jsonb;
  person uuid; redacted integer:=0;
begin
  result:=app_private.field_operations_map_page_00930_inner(
    p_project,p_from,p_to,p_worker,p_geography,p_status,p_quality,p_layers,
    p_review_only,p_cursor_at,p_cursor_id,p_page_size);
  for row_value in select * from jsonb_array_elements(
      coalesce(result->'rows','[]'::jsonb)) loop
    if row_value->>'layer'='case_follow_up'
        and row_value->>'latitude' is not null then
      select f.person_id into person from public.beneficiary_case_followups f
        where f.id=nullif(row_value->>'source_id','')::uuid;
      if app_private.survey_consent_withdrawn(person) then
        redacted:=redacted+1;
        row_value:=row_value||jsonb_build_object('latitude',null,
          'longitude',null,'accuracy_m',null,'note',null,
          'person_id',person,'gps_redacted',true);
      else
        row_value:=row_value||jsonb_build_object('person_id',person,
          'gps_redacted',false);
      end if;
    end if;
    rows_out:=rows_out||jsonb_build_array(row_value);
  end loop;
  return result||jsonb_build_object('rows',rows_out,
    'case_gps_withdrawal_redacted_rows',redacted);
end;$$;

alter function public.registry_match_candidates(uuid) set schema app_private;
alter function app_private.registry_match_candidates(uuid)
  rename to registry_match_candidates_00930_inner;
revoke all on function app_private.registry_match_candidates_00930_inner(uuid)
  from public,anon,authenticated;
create function public.registry_match_candidates(p_person uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare person public.registry_persons; tier text; result jsonb;
begin
  select * into person from public.registry_persons where id=p_person;
  if not found then raise exception 'Registry review permission required'; end if;
  tier:=app_private.operations_tier(person.project_id,null);
  if tier='auditor' then return '[]'::jsonb; end if;
  result:=app_private.registry_match_candidates_00930_inner(p_person);
  if app_private.operations_exact_tier(tier) then
    perform app_private.log_operations_read('registry_match_candidates',
      (select sp.organization_id from public.survey_projects sp
        where sp.id=person.project_id),
      person.project_id,null,p_person,tier,jsonb_array_length(result));
    return result;
  end if;
  return app_private.redact_operations_jsonb(result);
end;$$;

-- Controlled-sharing context: source/requesting NGO admins keep
-- exact identity for their decision; platform standing access is
-- redacted unless a break-glass session covers an involved project.
alter function public.data_access_request_context(uuid) set schema app_private;
alter function app_private.data_access_request_context(uuid)
  rename to data_access_request_context_00930_inner;
revoke all on function app_private.data_access_request_context_00930_inner(uuid)
  from public,anon,authenticated;
create function public.data_access_request_context(p_request uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; exact boolean;
begin
  result:=app_private.data_access_request_context_00930_inner(p_request);
  exact:=app_private.ngo_admin((result->>'requesting_organization_id')::uuid)
    or app_private.ngo_admin((result->>'source_organization_id')::uuid)
    or (app_private.is_platform_gps_role() and exists(
      select 1 from public.registry_persons p
      where (p.id=nullif(result#>>'{requesting_record,id}','')::uuid
          or p.id in (select (e->>'id')::uuid
            from jsonb_array_elements(coalesce(result->'source_records','[]'::jsonb)) e))
        and app_private.break_glass_reason(p.project_id) is not null));
  if exact then
    perform app_private.log_operations_read('data_access_request_context',
      (result->>'source_organization_id')::uuid,null,null,null,
      case when app_private.can_manage_surveys()
        and not app_private.ngo_admin((result->>'requesting_organization_id')::uuid)
        and not app_private.ngo_admin((result->>'source_organization_id')::uuid)
        then 'break_glass' else 'org_admin' end,1);
    return result||jsonb_build_object('redacted',false,
      'withheld_fields','[]'::jsonb);
  end if;
  return app_private.redact_operations_jsonb(result)
    ||jsonb_build_object('access_tier','platform','redacted',true,
      'withheld_fields','["identity","birth_date"]'::jsonb);
end;$$;

-- Task queue/detail: assignee/creator/project-manager/org-admin
-- keep title/free text; platform standing, auditor and other role
-- readers get metadata only (titles/metadata embed names, B-07).
create function app_private.operations_task_exact(p_row jsonb) returns boolean
language sql stable security definer set search_path='' as $$
  select app_private.is_active() and (
    nullif(p_row->>'assigned_to','')::uuid=auth.uid()
    or nullif(p_row->>'created_by','')::uuid=auth.uid()
    or app_private.operations_project_exact(
      nullif(p_row->>'project_id','')::uuid)
    or (nullif(p_row->>'organization_id','')::uuid is not null
      and app_private.ngo_admin(
        nullif(p_row->>'organization_id','')::uuid)));
$$;
revoke all on function app_private.operations_task_exact(jsonb)
  from public,anon,authenticated;

alter function public.operational_task_queue(text,uuid,uuid,integer)
  set schema app_private;
alter function app_private.operational_task_queue(text,uuid,uuid,integer)
  rename to operational_task_queue_00930_inner;
revoke all on function app_private.operational_task_queue_00930_inner(text,uuid,uuid,integer)
  from public,anon,authenticated;
create function public.operational_task_queue(
  p_view text default 'all',p_organization uuid default null,
  p_project uuid default null,p_limit integer default 200
) returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; rows_out jsonb:='[]'::jsonb; row_value jsonb;
  redacted integer:=0;
begin
  result:=app_private.operational_task_queue_00930_inner(
    p_view,p_organization,p_project,p_limit);
  for row_value in select * from jsonb_array_elements(
      coalesce(result->'rows','[]'::jsonb)) loop
    if app_private.operations_task_exact(row_value) then
      rows_out:=rows_out||jsonb_build_array(row_value);
    else
      redacted:=redacted+1;
      rows_out:=rows_out||jsonb_build_array(
        app_private.redact_operations_jsonb(row_value));
    end if;
  end loop;
  return result||jsonb_build_object('rows',rows_out,'redacted',redacted>0,
    'withheld_fields',case when redacted>0
      then '["sensitive_free_text"]'::jsonb else '[]'::jsonb end);
end;$$;

alter function public.operational_task_detail(uuid,uuid,uuid)
  set schema app_private;
alter function app_private.operational_task_detail(uuid,uuid,uuid)
  rename to operational_task_detail_00930_inner;
revoke all on function app_private.operational_task_detail_00930_inner(uuid,uuid,uuid)
  from public,anon,authenticated;
create function public.operational_task_detail(
  p_task uuid,p_organization uuid default null,p_project uuid default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  result:=app_private.operational_task_detail_00930_inner(
    p_task,p_organization,p_project);
  if result is null or app_private.operations_task_exact(result) then
    return result;
  end if;
  return app_private.redact_operations_jsonb(result)
    ||jsonb_build_object('redacted',true,
      'withheld_fields','["sensitive_free_text"]'::jsonb);
end;$$;

-- ------------------------------------------------------------------
-- New page/detail RPCs replacing direct sensitive-table reads in
-- the UI (registry record, needs, assistance timeline, dashboards).
-- ------------------------------------------------------------------
create function public.operations_person_detail(p_person uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare person public.registry_persons; tier text; exact boolean; result jsonb;
begin
  select * into person from public.registry_persons where id=p_person;
  if not found then raise exception 'Registry record not available'; end if;
  tier:=app_private.operations_tier(person.project_id,null);
  exact:=coalesce(app_private.operations_exact_tier(tier),false)
    or (tier is null and app_private.can_read_person(p_person));
  if not exact and (tier is null or tier not in ('platform','auditor')) then
    raise exception 'Registry record not available';
  end if;
  if exact and tier is null then tier:='assigned_worker'; end if;
  select jsonb_build_object(
    'person',to_jsonb(person),
    'household',(select to_jsonb(h) from public.registry_households h
      where h.id=person.household_id),
    'history',coalesce((select jsonb_agg(to_jsonb(r) order by r.version desc)
      from (select * from public.registry_person_revisions
        where person_id=p_person order by version desc limit 50) r),'[]'::jsonb),
    'access_tier',tier,'redacted',not exact,
    'withheld_fields',case when exact then '[]'::jsonb
      else '["identity","birth_date","household","revision_snapshots"]'::jsonb end)
    into result;
  if exact then
    perform app_private.log_operations_read('operations_person_detail',
      (select sp.organization_id from public.survey_projects sp
        where sp.id=person.project_id),
      person.project_id,null,p_person,tier,1);
    return result;
  end if;
  result:=app_private.redact_operations_jsonb(result);
  if result->'household' is not null and jsonb_typeof(result->'household')='object' then
    result:=jsonb_set(result,'{household,label}','null'::jsonb);
  end if;
  return result;
end;$$;

create function public.operations_household_options(
  p_project uuid,p_query text default ''
) returns jsonb language plpgsql security definer set search_path='' as $$
declare tier text; exact boolean; result jsonb;
begin
  tier:=app_private.operations_tier(p_project,null);
  exact:=coalesce(app_private.operations_exact_tier(tier),false);
  if not exact and (tier is null or tier not in ('platform','auditor')) then
    raise exception 'Registry review permission required';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id',h.id,'project_id',h.project_id,
      'label',case when exact then h.label end,
      'geography_id',h.geography_id,'created_by',h.created_by,
      'created_at',h.created_at) order by h.label,h.id),'[]'::jsonb)
    into result
  from (select * from public.registry_households
    where project_id=p_project
      and (coalesce(p_query,'')=''
        or label ilike '%'||replace(replace(p_query,'%',''),'_','')||'%')
    order by label,id limit 50) h;
  return jsonb_build_object('rows',result,'access_tier',tier,
    'redacted',not exact);
end;$$;

create function public.operations_registry_page(
  p_project uuid,p_query text default '',p_page integer default 0
) returns jsonb language plpgsql security definer set search_path='' as $$
declare tier text; exact boolean; result jsonb; page_no integer:=greatest(coalesce(p_page,0),0);
begin
  tier:=app_private.operations_tier(p_project,null);
  exact:=coalesce(app_private.operations_exact_tier(tier),false);
  if not exact and (tier is null or tier not in ('platform','auditor'))
      and not app_private.can_read_project(p_project) then
    raise exception 'Registry access required';
  end if;
  with visible as (
    select p.* from public.registry_persons p
    where p.project_id=p_project
      and (exact or tier in ('platform','auditor')
        or app_private.can_read_person(p.id))
      and (coalesce(p_query,'')='' or not exact and tier in ('platform','auditor')
        or p.full_name ilike '%'||replace(replace(p_query,'%',''),'_','')||'%')
    order by p.full_name,p.id
    limit 51 offset page_no*50
  )
  select jsonb_build_object(
    'rows',coalesce((select jsonb_agg(jsonb_build_object(
      'id',v.id,'registry_no',v.registry_no,'project_id',v.project_id,
      'household_id',v.household_id,
      'full_name',case when exact or tier is null then v.full_name end,
      'birth_date',case when exact then v.birth_date end,
      'identity_status',v.identity_status,'created_by',v.created_by,
      'created_at',v.created_at,'version',v.version,
      'household_label',case when exact or tier is null
        then (select h.label from public.registry_households h
          where h.id=v.household_id) end,
      'household_geography_id',(select h.geography_id
        from public.registry_households h where h.id=v.household_id)
    ) order by v.full_name,v.id)
    from (select * from visible limit 50) v),'[]'::jsonb),
    'has_more',(select count(*) from visible)>50,
    'page',page_no,'access_tier',coalesce(tier,'assigned_worker'),
    'redacted',not exact and tier is not null) into result;
  if exact then
    perform app_private.log_operations_read('operations_registry_page',
      (select sp.organization_id from public.survey_projects sp
        where sp.id=p_project),p_project,null,null,tier,
      jsonb_array_length(result->'rows'));
  end if;
  return result;
end;$$;

create function public.operations_match_history(p_person uuid,p_other uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare person public.registry_persons; tier text; exact boolean; result jsonb;
  a uuid:=least(p_person,p_other); b uuid:=greatest(p_person,p_other);
begin
  select * into person from public.registry_persons where id=p_person;
  if not found then raise exception 'Registry review permission required'; end if;
  tier:=app_private.operations_tier(person.project_id,null);
  exact:=coalesce(app_private.operations_exact_tier(tier),false);
  if not exact and (tier is null or tier not in ('platform','auditor')) then
    raise exception 'Registry review permission required';
  end if;
  select coalesce(jsonb_agg(to_jsonb(r) order by r.version desc),'[]'::jsonb)
    into result
  from (select * from public.registry_match_revisions
    where person_a=a and person_b=b order by version desc limit 50) r;
  if exact then
    perform app_private.log_operations_read('operations_match_history',
      (select sp.organization_id from public.survey_projects sp
        where sp.id=person.project_id),
      person.project_id,null,p_person,tier,jsonb_array_length(result));
    return jsonb_build_object('rows',result,'access_tier',tier,'redacted',false);
  end if;
  return jsonb_build_object('rows',app_private.redact_operations_jsonb(result),
    'access_tier',tier,'redacted',true);
end;$$;

create function public.operations_assistance_page(
  p_person uuid,p_page integer default 0
) returns jsonb language plpgsql security definer set search_path='' as $$
declare person public.registry_persons; tier text; exact boolean; result jsonb;
  page_no integer:=greatest(coalesce(p_page,0),0);
begin
  select * into person from public.registry_persons where id=p_person;
  if not found then raise exception 'Assistance access required'; end if;
  tier:=app_private.operations_tier(person.project_id,null);
  exact:=coalesce(app_private.operations_exact_tier(tier),false);
  if not exact and (tier is null or tier not in ('platform','auditor')) then
    raise exception 'Assistance access required';
  end if;
  with visible as (
    select a.* from public.assistance_entries a
    where a.person_id=p_person
    order by a.delivered_on desc,a.id
    limit 51 offset page_no*50
  )
  select jsonb_build_object(
    'rows',coalesce((select jsonb_agg(to_jsonb(v)
      order by v.delivered_on desc,v.id)
      from (select * from visible limit 50) v),'[]'::jsonb),
    'has_more',(select count(*) from visible)>50,'page',page_no,
    'access_tier',tier,'redacted',not exact,
    'withheld_fields',case when exact then '[]'::jsonb
      else '["identity_snapshot","sensitive_free_text"]'::jsonb end)
    into result;
  if exact then
    perform app_private.log_operations_read('operations_assistance_page',
      (select sp.organization_id from public.survey_projects sp
        where sp.id=person.project_id),
      person.project_id,null,p_person,tier,
      jsonb_array_length(result->'rows'));
    return result;
  end if;
  return result||jsonb_build_object('rows',
    app_private.redact_operations_jsonb(result->'rows'));
end;$$;

create function public.operations_assistance_recent(
  p_organization uuid default null,p_project uuid default null,
  p_limit integer default 8
) returns jsonb language plpgsql security definer set search_path='' as $$
declare lim integer:=least(greatest(coalesce(p_limit,8),1),50); result jsonb;
begin
  if not app_private.is_active() then raise exception 'Active account required'; end if;
  select jsonb_build_object('rows',coalesce(jsonb_agg(to_jsonb(x)
      order by x.created_at desc,x.id),'[]'::jsonb)) into result
  from (select a.id,a.project_id,sp.organization_id,a.person_id,a.kind,
      a.category,a.program,a.description,a.amount_pkr,a.quantity,a.unit,
      a.delivered_on,a.funding_source,a.evidence_reference,
      a.next_eligible_on,a.status,a.version,a.created_at,a.void_reason,
      a.voided_at
    from public.assistance_entries a
    join public.survey_projects sp on sp.id=a.project_id
    where (p_organization is null or sp.organization_id=p_organization)
      and (p_project is null or a.project_id=p_project)
      and (app_private.can_manage_project(a.project_id)
        or app_private.is_operations_auditor())
    order by a.created_at desc,a.id limit lim) x;
  if app_private.is_operations_auditor() then
    return result||jsonb_build_object('rows',
      app_private.redact_operations_jsonb(result->'rows'),
      'access_tier','auditor','redacted',true);
  end if;
  return app_private.operations_page_redact(result,'operations_assistance_recent');
end;$$;

create function public.operations_needs_page(
  p_project uuid,p_person uuid default null,p_status text default null,
  p_category text default null,p_overdue boolean default false,
  p_page integer default 0
) returns jsonb language plpgsql security definer set search_path='' as $$
declare tier text; exact boolean; result jsonb;
  page_no integer:=greatest(coalesce(p_page,0),0);
  today date:=(now() at time zone 'UTC')::date;
begin
  tier:=app_private.operations_tier(p_project,null);
  exact:=coalesce(app_private.operations_exact_tier(tier),false);
  if not exact and (tier is null or tier not in ('platform','auditor')) then
    raise exception 'Needs review permission required';
  end if;
  with visible as (
    select n.* from public.beneficiary_needs n
    where n.project_id=p_project
      and (p_person is null or n.person_id=p_person)
      and (p_status is null or p_status='' or n.status=p_status)
      and (p_category is null or p_category='' or n.category=p_category)
      and (not coalesce(p_overdue,false)
        or (n.status in ('open','in_progress','needs_review')
          and n.follow_up_on<today))
    order by n.follow_up_on nulls last,n.id
    limit 51 offset page_no*50
  )
  select jsonb_build_object(
    'rows',coalesce((select jsonb_agg(to_jsonb(v)||jsonb_build_object(
        'beneficiary_name',case when exact
          then (select p.full_name from public.registry_persons p
            where p.id=v.person_id) end,
        'registry_no',(select p.registry_no from public.registry_persons p
          where p.id=v.person_id))
      order by v.follow_up_on nulls last,v.id)
      from (select * from visible limit 50) v),'[]'::jsonb),
    'has_more',(select count(*) from visible)>50,'page',page_no,
    'access_tier',tier,'redacted',not exact,
    'withheld_fields',case when exact then '[]'::jsonb
      else '["identity","identity_snapshot","sensitive_free_text"]'::jsonb end)
    into result;
  if exact then
    perform app_private.log_operations_read('operations_needs_page',
      (select sp.organization_id from public.survey_projects sp
        where sp.id=p_project),p_project,null,p_person,tier,
      jsonb_array_length(result->'rows'));
    return result;
  end if;
  return result||jsonb_build_object('rows',
    app_private.redact_operations_jsonb(result->'rows'));
end;$$;

create function public.operations_need_detail(
  p_need uuid,p_page integer default 0,p_link_page integer default 0
) returns jsonb language plpgsql security definer set search_path='' as $$
declare need public.beneficiary_needs; tier text; exact boolean; result jsonb;
  page_no integer:=greatest(coalesce(p_page,0),0);
  link_page_no integer:=greatest(coalesce(p_link_page,0),0);
begin
  select * into need from public.beneficiary_needs where id=p_need;
  if not found then raise exception 'Need not available'; end if;
  tier:=app_private.operations_tier(need.project_id,null);
  exact:=coalesce(app_private.operations_exact_tier(tier),false);
  if not exact and (tier is null or tier not in ('platform','auditor')) then
    raise exception 'Need not available';
  end if;
  with entries as (
    select a.* from public.assistance_entries a
    where a.person_id=need.person_id and a.status='recorded'
    order by a.delivered_on desc,a.id limit 51 offset page_no*50
  ), links as (
    select l.* from public.need_assistance_links l
    where l.need_id=p_need order by l.assistance_id
    limit 51 offset link_page_no*50
  )
  select jsonb_build_object(
    'need',to_jsonb(need),
    'entries',coalesce((select jsonb_agg(to_jsonb(e)
      order by e.delivered_on desc,e.id)
      from (select * from entries limit 50) e),'[]'::jsonb),
    'entries_has_more',(select count(*) from entries)>50,
    'links',coalesce((select jsonb_agg(to_jsonb(l)||jsonb_build_object(
        'entry',(select to_jsonb(a) from public.assistance_entries a
          where a.id=l.assistance_id)) order by l.assistance_id)
      from (select * from links limit 50) l),'[]'::jsonb),
    'links_has_more',(select count(*) from links)>50,
    'access_tier',tier,'redacted',not exact,
    'withheld_fields',case when exact then '[]'::jsonb
      else '["identity_snapshot","sensitive_free_text"]'::jsonb end)
    into result;
  if exact then
    perform app_private.log_operations_read('operations_need_detail',
      (select sp.organization_id from public.survey_projects sp
        where sp.id=need.project_id),
      need.project_id,null,need.person_id,tier,1);
    return result;
  end if;
  return app_private.redact_operations_jsonb(result)
    ||jsonb_build_object('access_tier',tier,'redacted',true,
      'withheld_fields','["identity_snapshot","sensitive_free_text"]'::jsonb);
end;$$;

create function public.operations_need_history(p_need uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare need public.beneficiary_needs; tier text; exact boolean; result jsonb;
begin
  select * into need from public.beneficiary_needs where id=p_need;
  if not found then raise exception 'Need not available'; end if;
  tier:=app_private.operations_tier(need.project_id,null);
  exact:=coalesce(app_private.operations_exact_tier(tier),false);
  if not exact and (tier is null or tier not in ('platform','auditor')) then
    raise exception 'Need not available';
  end if;
  select jsonb_build_object(
    'history',coalesce((select jsonb_agg(to_jsonb(r) order by r.version desc)
      from (select * from public.need_revisions where need_id=p_need
        order by version desc limit 50) r),'[]'::jsonb),
    'link_history',coalesce((select jsonb_agg(to_jsonb(r)
        order by r.recorded_at desc,r.assistance_id,r.version desc)
      from (select * from public.need_link_revisions where need_id=p_need
        order by recorded_at desc,assistance_id,version desc limit 50) r),
      '[]'::jsonb),
    'access_tier',tier,'redacted',not exact) into result;
  if exact then
    perform app_private.log_operations_read('operations_need_history',
      (select sp.organization_id from public.survey_projects sp
        where sp.id=need.project_id),
      need.project_id,null,need.person_id,tier,1);
    return result;
  end if;
  return app_private.redact_operations_jsonb(result)
    ||jsonb_build_object('access_tier',tier,'redacted',true);
end;$$;

revoke all on function public.beneficiary_case_queue(uuid,uuid,text,text,integer),
  public.assistance_distribution_plan_queue(uuid,uuid,text,integer),
  public.beneficiary_case_followup_queue(uuid,uuid,text,text,date,date,integer),
  public.assistance_ledger(uuid,uuid,text,text,date,date,integer),
  public.beneficiary_case_detail(uuid),
  public.beneficiary_case_ownership_detail(uuid),
  public.beneficiary_case_intake_options(uuid,uuid,uuid),
  public.my_delegated_case_queue(text,uuid,integer),
  public.my_delegated_followup_queue(text,uuid,integer),
  public.my_delegated_case_detail(uuid),
  public.field_operations_map_page(uuid,date,date,uuid,uuid,text,text,text[],boolean,timestamptz,text,integer),
  public.registry_match_candidates(uuid),
  public.data_access_request_context(uuid),
  public.operational_task_queue(text,uuid,uuid,integer),
  public.operational_task_detail(uuid,uuid,uuid),
  public.operations_person_detail(uuid),
  public.operations_household_options(uuid,text),
  public.operations_registry_page(uuid,text,integer),
  public.operations_match_history(uuid,uuid),
  public.operations_assistance_page(uuid,integer),
  public.operations_assistance_recent(uuid,uuid,integer),
  public.operations_needs_page(uuid,uuid,text,text,boolean,integer),
  public.operations_need_detail(uuid,integer,integer),
  public.operations_need_history(uuid)
  from public,anon,authenticated;
grant execute on function public.beneficiary_case_queue(uuid,uuid,text,text,integer),
  public.assistance_distribution_plan_queue(uuid,uuid,text,integer),
  public.beneficiary_case_followup_queue(uuid,uuid,text,text,date,date,integer),
  public.assistance_ledger(uuid,uuid,text,text,date,date,integer),
  public.beneficiary_case_detail(uuid),
  public.beneficiary_case_ownership_detail(uuid),
  public.beneficiary_case_intake_options(uuid,uuid,uuid),
  public.my_delegated_case_queue(text,uuid,integer),
  public.my_delegated_followup_queue(text,uuid,integer),
  public.my_delegated_case_detail(uuid),
  public.field_operations_map_page(uuid,date,date,uuid,uuid,text,text,text[],boolean,timestamptz,text,integer),
  public.registry_match_candidates(uuid),
  public.data_access_request_context(uuid),
  public.operational_task_queue(text,uuid,uuid,integer),
  public.operational_task_detail(uuid,uuid,uuid),
  public.operations_person_detail(uuid),
  public.operations_household_options(uuid,text),
  public.operations_registry_page(uuid,text,integer),
  public.operations_match_history(uuid,uuid),
  public.operations_assistance_page(uuid,integer),
  public.operations_assistance_recent(uuid,uuid,integer),
  public.operations_needs_page(uuid,uuid,text,text,boolean,integer),
  public.operations_need_detail(uuid,integer,integer),
  public.operations_need_history(uuid)
  to authenticated;

create function public.operations_sharing_detail(p_request uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.data_access_requests; result jsonb;
begin
  select * into r from public.data_access_requests where id=p_request;
  if not found or not (app_private.ngo_admin(r.requesting_organization_id)
      or app_private.ngo_admin(r.source_organization_id)
      or app_private.can_manage_surveys()) then
    raise exception 'Data access request permission required';
  end if;
  select jsonb_build_object(
    'request_id',r.id,'purpose',r.purpose,'source_note',r.source_note,
    'poem_note',r.poem_note,
    'grant_purpose',(select g.purpose from public.data_access_grants g
      where g.request_id=r.id order by g.granted_at desc limit 1),
    'grant_revoke_reason',(select g.revoke_reason
      from public.data_access_grants g
      where g.request_id=r.id order by g.granted_at desc limit 1))
    into result;
  perform app_private.log_operations_read('operations_sharing_detail',
    r.source_organization_id,null,null,null,
    case when app_private.can_manage_surveys()
      and not app_private.ngo_admin(r.requesting_organization_id)
      and not app_private.ngo_admin(r.source_organization_id)
      then 'platform' else 'org_admin' end,1);
  return result;
end;$$;
revoke all on function public.operations_sharing_detail(uuid)
  from public,anon,authenticated;
grant execute on function public.operations_sharing_detail(uuid)
  to authenticated;
