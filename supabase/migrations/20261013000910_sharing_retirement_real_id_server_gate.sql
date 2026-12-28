-- Sharing retirement + real-ID server gate (volunteers audit V-2/V-3/V-5,
-- owner-approved 2026-12-28). Repo-only until owner db push; the frontend
-- already hides both surfaces, so it degrades gracefully before that.
-- Real GPS/ID/money OFF; 2.46 not started; 2.45 exit gate unchanged.
--
-- 1. Permanent profile sharing is retired on the server, not just in the
--    UI: set_profile_sharing refuses with a clear retired message, and
--    legacy profile_shares rows are inert -- ngo_profile_access and the
--    00900 profile_access_tier no longer honor them, and the
--    organizations read policy no longer uses them. Rows are NOT deleted
--    (history); they grant nothing. Access follows current
--    recruitment/assignment/membership relationships only.
-- 2. Real-ID intake is server-enforced OFF. app_private flag
--    'real_id_intake' defaults false and matches the client
--    REAL_ID_INTAKE_ENABLED=false. While off, identity document
--    upload reservation/finish, identity submission (self or reviewer,
--    worker or beneficiary) and identity review all refuse. Flipping it
--    is owner-only by deliberate migration/SQL as the database owner or
--    service role (no authenticated grant, RLS deny-all), requires a
--    recorded reason, and every change is audit-logged. Synthetic
--    records already stored are untouched; withdraw/revoke/expire/queue
--    and non-identity document quarantine are unchanged.
-- 3. Consent minimal wiring: a latest-event withdrawal of
--    identity_verification or document_processing consent blocks
--    identity intake; document_processing withdrawal also blocks new
--    volunteer document uploads. (data_sharing withdrawal has nothing
--    left to revoke once sharing is retired above.)

-- ---------------------------------------------------------------- flag
create table app_private.platform_intake_flags (
  flag text primary key check (flag in ('real_id_intake')),
  enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.accounts(id),
  change_reason text check (change_reason is null
    or length(trim(change_reason)) between 10 and 1000)
);
insert into app_private.platform_intake_flags(flag, enabled, change_reason)
values ('real_id_intake', false,
  '00910: real-ID intake server gate defaults OFF (owner decision pending)');
alter table app_private.platform_intake_flags enable row level security;
-- Deny-all for clients: no policies, no authenticated/anon grants. Only
-- the database owner (migration/SQL editor) or service_role can flip it.
revoke all on app_private.platform_intake_flags from public, anon, authenticated;
grant select, update on app_private.platform_intake_flags to service_role;

create function app_private.guard_intake_flag_change() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Intake flags cannot be deleted; set enabled=false with a reason';
  end if;
  if tg_op = 'UPDATE' and new.enabled is distinct from old.enabled then
    if new.change_reason is null
       or length(trim(new.change_reason)) < 10
       or new.change_reason is not distinct from old.change_reason then
      raise exception 'Changing real-ID intake requires a new recorded reason (deliberate owner decision)';
    end if;
    new.updated_at := now();
    insert into public.audit_events(actor_id, action, detail)
    values (new.updated_by, 'real_id_intake_flag_changed',
      jsonb_build_object('flag', new.flag, 'enabled', new.enabled,
        'previous_enabled', old.enabled, 'reason', trim(new.change_reason)));
  end if;
  return new;
end;
$$;
create trigger platform_intake_flags_guard
  before insert or update or delete on app_private.platform_intake_flags
  for each row execute function app_private.guard_intake_flag_change();
revoke all on function app_private.guard_intake_flag_change()
  from public, anon, authenticated;

create function app_private.real_id_intake_enabled() returns boolean
language sql stable security definer set search_path='' as $$
  select coalesce((select enabled from app_private.platform_intake_flags
    where flag = 'real_id_intake'), false);
$$;
revoke all on function app_private.real_id_intake_enabled()
  from public, anon, authenticated;

create function app_private.assert_real_id_intake_enabled() returns void
language plpgsql stable security definer set search_path='' as $$
begin
  if not app_private.real_id_intake_enabled() then
    raise exception 'Real identity intake is OFF on the server. Identity documents and identity verification are not being accepted.';
  end if;
end;
$$;
revoke all on function app_private.assert_real_id_intake_enabled()
  from public, anon, authenticated;

-- ------------------------------------------------------------- consent
-- Latest consent-ledger event (append order) for a purpose is a withdrawal.
create function app_private.consent_withdrawn(
  p_subject_type text, p_subject uuid, p_purpose text
) returns boolean language sql stable security definer set search_path='' as $$
  select p_subject is not null and coalesce((
    select event_type = 'withdrawn' from public.consent_ledger
    where subject_type = p_subject_type and subject_id = p_subject
      and purpose = p_purpose
    order by id desc limit 1), false);
$$;
revoke all on function app_private.consent_withdrawn(text, uuid, text)
  from public, anon, authenticated;

create function app_private.assert_identity_consent(
  p_subject_type text, p_subject uuid
) returns void language plpgsql stable security definer set search_path='' as $$
begin
  if app_private.consent_withdrawn(p_subject_type, p_subject, 'identity_verification') then
    raise exception 'Identity verification consent has been withdrawn for this person; intake is blocked until consent is granted again.';
  end if;
  if p_subject_type = 'account'
     and app_private.consent_withdrawn('account', p_subject, 'document_processing') then
    raise exception 'Document processing consent has been withdrawn; identity document intake is blocked until consent is granted again.';
  end if;
end;
$$;
revoke all on function app_private.assert_identity_consent(text, uuid)
  from public, anon, authenticated;

-- ------------------------------------------- 1. sharing retirement
create or replace function public.set_profile_sharing(p_org uuid, p_allowed boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
  raise exception 'Permanent profile sharing is retired. Organization access now follows current application, invitation, assignment or membership relationships only.';
end;
$$;
revoke all on function public.set_profile_sharing(uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.set_profile_sharing(uuid, boolean)
  to authenticated;

-- Legacy profile_shares rows grant nothing from here on.
create or replace function app_private.ngo_profile_access(org uuid, subject uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select app_private.ngo_admin(org)
 and app_private.ngo_scoped_profile_access(org, subject);
$$;
revoke all on function app_private.ngo_profile_access(uuid, uuid)
  from public, anon, authenticated;
grant execute on function app_private.ngo_profile_access(uuid, uuid)
  to authenticated;

-- 00900 tier function, minus the legacy-share recruitment branch.
create or replace function app_private.profile_access_tier(org uuid, subject uuid)
returns text language sql stable security definer set search_path='' as $$
  select case
    when not app_private.is_active() then null
    when subject = auth.uid() then 'self'
    when app_private.can_manage_volunteers() then 'staff'
    when org is null or not app_private.ngo_admin(org) then null
    when not exists(
      select 1 from public.accounts a
      join public.volunteer_profiles v on v.user_id = a.id
      where a.id = subject and a.status = 'active' and v.status <> 'suspended'
    ) then null
    when exists(
      select 1 from public.work_assignments w
      where w.organization_id = org and w.user_id = subject and w.status = 'active'
    ) or exists(
      select 1 from public.survey_assignments sa
      join public.survey_projects p on p.id = sa.project_id
      where p.organization_id = org and sa.user_id = subject and sa.active
    ) or exists(
      select 1 from public.organization_memberships m
      where m.organization_id = org and m.user_id = subject and m.status = 'active'
    ) then 'full'
    when exists(
      select 1 from public.work_assignments w
      where w.organization_id = org and w.user_id = subject and w.status = 'offered'
    ) or exists(
      select 1 from public.work_invitations i
      join public.work_opportunities o on o.id = i.opportunity_id
      where i.organization_id = org and i.user_id = subject
        and i.status in ('pending','accepted')
        and o.status = 'open' and o.reply_by > now()
    ) then 'recruitment'
    else null
  end;
$$;
revoke all on function app_private.profile_access_tier(uuid, uuid)
  from public, anon, authenticated;
grant execute on function app_private.profile_access_tier(uuid, uuid)
  to authenticated;

alter policy org_read on public.organizations
  using (app_private.is_active() and (status = 'active'
    or app_private.can_manage_ngos()
    or exists (select 1 from public.organization_memberships m
      where m.organization_id = id and m.user_id = auth.uid())));

-- Truthful refusal messages (no more "profile grant").
create or replace function public.save_shortlist(
  p_org uuid, p_user uuid, p_status text, p_note text, p_version integer
) returns void language plpgsql security definer set search_path='' as $$
 declare v integer;
 begin
 if not app_private.ngo_profile_access(p_org,p_user) then raise exception 'Active NGO admin membership and a current recruitment or assignment relationship with this volunteer are required'; end if;
 if p_status is null or p_status not in ('shortlisted','considering','selected','not_selected','remove') or p_note is null or length(p_note)>2000 then raise exception 'Invalid shortlist decision or note'; end if;
 perform pg_advisory_xact_lock(hashtext(p_org::text||p_user::text));
 select version into v from public.volunteer_shortlists where organization_id=p_org and user_id=p_user for update;
 if coalesce(v,0) is distinct from p_version then raise exception 'Shortlist changed. Reload before saving.'; end if;
 if p_status='remove' then delete from public.volunteer_shortlists where organization_id=p_org and user_id=p_user;
 else insert into public.volunteer_shortlists(organization_id,user_id,status,note,updated_by) values(p_org,p_user,p_status,trim(p_note),auth.uid()) on conflict(organization_id,user_id) do update set status=excluded.status,note=excluded.note,updated_by=excluded.updated_by,updated_at=now(),version=public.volunteer_shortlists.version+1;end if;
 insert into public.audit_events(actor_id,organization_id,action,detail) values(auth.uid(),p_org,'shortlist_updated',jsonb_build_object('subject',p_user,'status',p_status,'previous_version',coalesce(v,0)));
 end; $$;
revoke all on function public.save_shortlist(uuid, uuid, text, text, integer)
  from public, anon, authenticated;
grant execute on function public.save_shortlist(uuid, uuid, text, text, integer)
  to authenticated;

-- Truthful refusal message (invitation path follows relationships).
create or replace function public.send_work_invitation(p_opportunity uuid,p_user uuid) returns uuid language plpgsql security definer set search_path='' as $$
declare o public.work_opportunities;new_id uuid;v public.volunteer_profiles;
begin
 select * into o from public.work_opportunities where id=p_opportunity for update;
 if not found or not app_private.ngo_profile_access(o.organization_id,p_user) then raise exception 'Active NGO admin membership and a current recruitment or assignment relationship with this volunteer are required';end if;
 if p_user=auth.uid() then raise exception 'Cannot invite yourself';end if;
 if o.status<>'open' or o.reply_by<=now() or not app_private.geo_active(o.geography_id) then raise exception 'Opportunity closed, expired or area inactive';end if;
 if not exists(select 1 from public.volunteer_shortlists where organization_id=o.organization_id and user_id=p_user and status in ('shortlisted','considering','selected')) then raise exception 'Shortlist the volunteer first';end if;
 if o.survey_project_id is not null then
  if not exists(select 1 from public.survey_projects where id=o.survey_project_id and organization_id=o.organization_id and status='active') then raise exception 'Survey project is not active';end if;
  select * into v from public.volunteer_profiles where user_id=p_user;
  if v.status<>'verified' or v.geography_id is null then raise exception 'Verified local volunteer required';end if;
  if not exists(with recursive areas as (select id from public.geographies where id=o.geography_id union all select g.id from public.geographies g join areas x on g.parent_id=x.id) select 1 from areas where id=v.geography_id) then raise exception 'Volunteer location is outside the opportunity area';end if;
  if o.required_skill<>'' and strpos(lower(coalesce(v.details->>'skills','')),lower(o.required_skill))=0 then raise exception 'Volunteer profile does not list the required skill';end if;
  if o.required_language<>'' and strpos(lower(coalesce(v.details->>'languages','')),lower(o.required_language))=0 then raise exception 'Volunteer profile does not list the required language';end if;
 end if;
 insert into public.work_invitations(opportunity_id,organization_id,user_id,created_by,volunteer_name) values(o.id,o.organization_id,p_user,auth.uid(),(select full_name from public.accounts where id=p_user)) on conflict(opportunity_id,user_id) do nothing returning id into new_id;
 if new_id is null then raise exception 'This volunteer already has an invitation for this opportunity';end if;
 insert into public.notifications(user_id,title,body) values(p_user,'New NGO invitation','Open Invitations to review the opportunity and respond.');
 insert into public.audit_events(actor_id,subject_id,organization_id,action,detail) values(auth.uid(),p_user,o.organization_id,'invitation_sent',jsonb_build_object('id',new_id,'opportunity',o.id,'project',o.survey_project_id));return new_id;
end;$$;
revoke all on function public.send_work_invitation(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.send_work_invitation(uuid, uuid)
  to authenticated;

-- ------------------------------------- 2. real-ID gate: documents
-- 00780 body + intake/consent gates. Non-identity kinds are unchanged
-- except that document_processing consent withdrawal blocks new uploads.
create or replace function public.begin_document_upload(
  p_name text, p_type text, p_bytes bigint, p_kind text, p_sha256 text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare row public.volunteer_documents; new_id uuid := gen_random_uuid(); suffix text;
begin
  if not app_private.is_active() then raise exception 'Active account required'; end if;
  if p_kind = 'identity' then
    perform app_private.assert_real_id_intake_enabled();
    perform app_private.assert_identity_consent('account', auth.uid());
  elsif app_private.consent_withdrawn('account', auth.uid(), 'document_processing') then
    raise exception 'Document processing consent has been withdrawn; new document uploads are blocked until consent is granted again.';
  end if;
  perform 1 from public.volunteer_profiles
   where user_id = auth.uid() and status <> 'suspended' for update;
  if not found then raise exception 'Profile is suspended'; end if;
  if p_type not in ('application/pdf','image/jpeg','image/png')
     or p_bytes not between 1 and 5242880
     or length(p_name) not between 1 and 200 or p_name ~ '[/\\]'
     or p_kind not in ('cv','education','training','reference','identity')
  then raise exception 'Use a PDF, JPG or PNG up to 5 MiB with a valid file name'; end if;
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'A sha256 hash of the file is required for quarantine pinning';
  end if;
  if (select count(*) from public.volunteer_documents
       where user_id = auth.uid() and state <> 'deleted') >= 20 then
    raise exception 'Maximum 20 documents. Remove unused files or incomplete uploads first.';
  end if;
  suffix := case p_type when 'application/pdf' then '.pdf'
                        when 'image/png' then '.png' else '.jpg' end;
  insert into public.volunteer_documents(
    id, user_id, object_path, file_name, mime_type, byte_size, kind,
    sha256_hash, scan_status)
  values (new_id, auth.uid(), auth.uid()::text || '/' || new_id::text || suffix,
          p_name, p_type, p_bytes, p_kind, p_sha256, 'pending')
  returning * into row;
  return to_jsonb(row);
end;
$$;

-- 00780 body + identity-kind finish gate (a reservation made before this
-- migration cannot complete identity intake while the flag is off).
create or replace function public.finish_document_upload(p_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare d public.volunteer_documents; meta jsonb;
begin
  if not app_private.is_active() then raise exception 'Active account required'; end if;
  perform 1 from public.volunteer_profiles
   where user_id = auth.uid() and status <> 'suspended' for update;
  if not found then raise exception 'Profile is suspended'; end if;
  select * into d from public.volunteer_documents
   where id = p_id and user_id = auth.uid() for update;
  if not found then raise exception 'Document not found'; end if;
  if d.kind = 'identity' and d.state = 'uploading' then
    perform app_private.assert_real_id_intake_enabled();
    perform app_private.assert_identity_consent('account', auth.uid());
  end if;
  if d.state in ('quarantined','ready') then return; end if;
  if d.state <> 'uploading' then raise exception 'Invalid upload state'; end if;
  select metadata into meta from storage.objects
   where bucket_id = 'poem-private-documents' and name = d.object_path;
  if meta is null or coalesce((meta->>'size')::bigint, 0) <> d.byte_size
     or meta->>'mimetype' is distinct from d.mime_type then
    raise exception 'Uploaded object is missing or does not match the declared size/type';
  end if;
  update public.volunteer_documents
     set state = 'quarantined', scan_status = 'pending', version = version + 1
   where id = p_id;
  perform app_private.invalidate_document_review(auth.uid());
  insert into public.document_quarantine_events(
    document_id, owner_id, actor_id, event_type, scan_status, sha256_hash)
  values (p_id, auth.uid(), auth.uid(), 'quarantined', 'pending', d.sha256_hash);
  insert into public.audit_events(actor_id, subject_id, action, detail)
  values (auth.uid(), auth.uid(), 'document_uploaded',
          jsonb_build_object('id', p_id, 'kind', d.kind, 'state', 'quarantined',
                             'scan_status', 'pending'));
end;
$$;
revoke all on function
  public.begin_document_upload(text, text, bigint, text, text),
  public.finish_document_upload(uuid)
  from public, anon, authenticated;
grant execute on function
  public.begin_document_upload(text, text, bigint, text, text),
  public.finish_document_upload(uuid)
  to authenticated;

-- ------------------------------------- 2. real-ID gate: identity RPCs
-- 00790 bodies + intake/consent gates at the top. Withdraw, revoke,
-- expire, queue and duplicate-check are deliberately NOT gated.
create or replace function public.submit_identity_for_review(
  p_subject_type text, p_subject_id uuid,
  p_document_id uuid default null,
  p_method text default 'document_review',
  p_fingerprint text default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  r public.identity_records; v_org uuid; v_from text; v_dup boolean;
begin
  perform app_private.assert_real_id_intake_enabled();
  if not app_private.is_active() then raise exception 'Active account required'; end if;
  if p_subject_type not in ('worker','beneficiary') then
    raise exception 'Invalid identity subject type';
  end if;
  perform app_private.assert_identity_consent(
    case when p_subject_type = 'worker' then 'account' else 'beneficiary' end,
    p_subject_id);
  if p_method not in ('document_review','in_person','manual_attestation','third_party_provider') then
    raise exception 'Invalid verification method';
  end if;
  if p_fingerprint is not null and p_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'Identifier fingerprint must be a 64-hex salted hash';
  end if;
  if p_subject_type = 'worker' then
    if p_subject_id <> auth.uid() and not app_private.can_manage_volunteers() then
      raise exception 'Identity submission permission required';
    end if;
    if not exists (select 1 from public.accounts where id = p_subject_id) then
      raise exception 'Worker account not found';
    end if;
    if p_method = 'document_review' and p_document_id is null then
      raise exception 'Document review requires a released identity document';
    end if;
    if p_document_id is not null then
      perform app_private.assert_released_identity_document(p_subject_id, p_document_id);
    end if;
  else
    if not app_private.can_manage_volunteers() then
      raise exception 'Identity reviewer permission required';
    end if;
    if p_document_id is not null or p_method = 'document_review' then
      raise exception 'Beneficiary identity has no document store; use in-person/manual/third-party verification';
    end if;
    select p.organization_id into v_org
      from public.registry_persons rp
      join public.survey_projects p on p.id = rp.project_id
     where rp.id = p_subject_id;
    if not found then raise exception 'Beneficiary person not found'; end if;
  end if;

  perform set_config('app.identity_lifecycle_rpc', 'on', true);
  select * into r from public.identity_records
   where subject_type = p_subject_type and subject_id = p_subject_id
   for update;
  if found and r.state = 'verified' then
    raise exception 'Identity is already verified';
  end if;
  v_dup := p_fingerprint is not null and exists (
    select 1 from public.identity_records o
     where o.identifier_fingerprint = p_fingerprint
       and not (o.subject_type = p_subject_type and o.subject_id = p_subject_id)
       and o.state in ('pending_review','verified'));
  if not found then
    insert into public.identity_records(
      subject_type, subject_id, organization_id, state, verification_method,
      document_id, identifier_fingerprint, duplicate_flag)
    values (p_subject_type, p_subject_id, v_org, 'pending_review', p_method,
            p_document_id, p_fingerprint, v_dup)
    returning * into r;
    v_from := 'unverified';
  else
    v_from := r.state;
    update public.identity_records set
      state = 'pending_review', verification_method = p_method,
      document_id = p_document_id, organization_id = coalesce(v_org, organization_id),
      identifier_fingerprint = coalesce(p_fingerprint, identifier_fingerprint),
      duplicate_flag = v_dup,
      verified_by = null, verified_at = null, expires_at = null,
      decided_by = null, decided_at = null, decision_reason = null,
      updated_at = now(), version = version + 1
     where id = r.id returning * into r;
  end if;
  perform app_private.log_identity_event(r, auth.uid(), 'submitted', v_from);
  return jsonb_build_object('id', r.id, 'state', r.state,
    'duplicate_flag', case when app_private.can_manage_volunteers()
                           then r.duplicate_flag else false end);
end;
$$;

create or replace function public.review_identity(
  p_record_id uuid, p_decision text,
  p_reason text default null, p_method text default null,
  p_expires_at timestamptz default null, p_fingerprint text default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.identity_records; v_fp text; v_method text;
begin
  perform app_private.assert_real_id_intake_enabled();
  if not app_private.can_manage_volunteers() then
    raise exception 'Identity reviewer permission required';
  end if;
  if p_decision not in ('verified','rejected') then
    raise exception 'Invalid identity decision';
  end if;
  if p_fingerprint is not null and p_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'Identifier fingerprint must be a 64-hex salted hash';
  end if;
  select * into r from public.identity_records where id = p_record_id for update;
  if not found or r.state <> 'pending_review' then
    raise exception 'Pending identity submission not found';
  end if;
  if r.subject_type = 'worker' and r.subject_id = auth.uid() then
    raise exception 'Cannot verify your own identity';
  end if;
  -- Consent withdrawn after submission blocks verification (rejection of
  -- a pending record remains possible while intake is enabled).
  if p_decision = 'verified' then
    perform app_private.assert_identity_consent(
      case when r.subject_type = 'worker' then 'account' else 'beneficiary' end,
      r.subject_id);
  end if;
  perform set_config('app.identity_lifecycle_rpc', 'on', true);
  if p_decision = 'rejected' then
    if p_reason is null or length(trim(p_reason)) not between 5 and 1000 then
      raise exception 'A rejection reason of at least 5 characters is required';
    end if;
    update public.identity_records set
      state = 'rejected', decided_by = auth.uid(), decided_at = now(),
      decision_reason = trim(p_reason), updated_at = now(), version = version + 1
     where id = r.id returning * into r;
    perform app_private.log_identity_event(r, auth.uid(), 'rejected', 'pending_review', trim(p_reason));
    return jsonb_build_object('id', r.id, 'state', r.state, 'duplicate_flag', r.duplicate_flag);
  end if;
  v_method := coalesce(p_method, r.verification_method);
  if v_method not in ('document_review','in_person','manual_attestation','third_party_provider') then
    raise exception 'Invalid verification method';
  end if;
  if r.subject_type = 'worker' then
    if v_method = 'document_review' and r.document_id is null then
      raise exception 'Document review requires a released identity document';
    end if;
    if r.document_id is not null then
      perform app_private.assert_released_identity_document(r.subject_id, r.document_id);
    end if;
  end if;
  if p_expires_at is not null and p_expires_at <= now() then
    raise exception 'Identity expiry must be in the future';
  end if;
  v_fp := coalesce(p_fingerprint, r.identifier_fingerprint);
  if v_fp is not null and exists (
       select 1 from public.identity_records o
        where o.identifier_fingerprint = v_fp and o.id <> r.id
          and o.state = 'verified') then
    update public.identity_records set
      identifier_fingerprint = v_fp, duplicate_flag = true,
      updated_at = now(), version = version + 1
     where id = r.id returning * into r;
    perform app_private.log_identity_event(r, auth.uid(), 'duplicate_flagged', 'pending_review');
    return jsonb_build_object('id', r.id, 'state', r.state,
                              'verified', false, 'duplicate_flag', true);
  end if;
  update public.identity_records set
    state = 'verified', verification_method = v_method,
    identifier_fingerprint = v_fp,
    duplicate_flag = v_fp is not null and exists (
      select 1 from public.identity_records o
       where o.identifier_fingerprint = v_fp and o.id <> r.id
         and o.state = 'pending_review'),
    verified_by = auth.uid(), verified_at = now(),
    expires_at = coalesce(p_expires_at, now() + interval '2 years'),
    decided_by = auth.uid(), decided_at = now(),
    decision_reason = nullif(trim(coalesce(p_reason, '')), ''),
    updated_at = now(), version = version + 1
   where id = r.id returning * into r;
  perform app_private.log_identity_event(r, auth.uid(), 'verified', 'pending_review',
                                         nullif(trim(coalesce(p_reason, '')), ''));
  return jsonb_build_object('id', r.id, 'state', r.state, 'verified', true,
                            'duplicate_flag', r.duplicate_flag,
                            'expires_at', r.expires_at);
end;
$$;
revoke all on function
  public.submit_identity_for_review(text, uuid, uuid, text, text),
  public.review_identity(uuid, text, text, text, timestamptz, text)
  from public, anon, authenticated;
grant execute on function
  public.submit_identity_for_review(text, uuid, uuid, text, text),
  public.review_identity(uuid, text, text, text, timestamptz, text)
  to authenticated;
