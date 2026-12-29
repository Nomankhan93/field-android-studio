-- Step 3 server-authority enforcement (owner-directed 2026-12-29).
-- Screen hiding is not security: every dashboard/screen data path was
-- inventoried against RLS, column grants and RPC guards. The finance,
-- operations, survey and profile surfaces were already server-gated
-- (00840/00900/00930, can_read_finance, can_read_payables,
-- operational_report allowed_kinds). Four residual direct-read gaps
-- remained and are closed here, following the same pattern. No
-- capability is widened; the auditor audit_events global read is an
-- open owner decision and is NOT changed. Repo-only until owner
-- db push; the frontend degrades gracefully before that (explicit
-- safe-column selects, contact-detail RPC with pre-migration
-- fallback). Real GPS/ID/money OFF.
--
-- G1 accounts: can_manage_ngos()/can_manage_volunteers() let the
--    organization-review and Field-Worker-review specialists read
--    EVERY account row (email, full name, platform role, status),
--    including each other's queues and platform staff. The UI only
--    ever loads the account directory for admin/super_admin and the
--    caller's own row otherwise; specialist workflows use guarded
--    RPCs (organization_team, get_volunteer_profile, application
--    rows). Direct read is now self or platform admin only.
-- G2 organizations.phone/address: readable by every active account
--    through the directory policy, although no directory screen
--    displays them (Partner NGOs shows name/registration/contact
--    person/email, which stay directory fields). Phone/address move
--    to the entitled organization_contact_detail RPC
--    (org_settings_access: own-org admin or organization review).
-- G3 assignment_session_locations exact columns: latitude,
--    longitude, accuracy and the location note were directly
--    SELECTable by exact-GPS holders, bypassing the D10a tiering
--    and read-audit logging that attendance_workspace,
--    attendance_session_detail and field_operations_map_page
--    enforce. Exact columns are now RPC-only; safe metadata
--    (event type, permission state, quality, timestamps) stays
--    directly readable under the existing D10a row policy.
-- G4 organization_areas/organization_programs: the read policies
--    only checked that the organization row exists, so suspended
--    accounts and peers could read operating areas/programs of
--    inactive organizations. Now active account plus (active
--    organization, active membership, or organization review).

-- G1: account directory is self / platform-admin only.
alter policy accounts_read on public.accounts
  using (id = auth.uid() or app_private.is_admin());

-- G2: organization phone/address are RPC-only.
revoke all on public.organizations from public, anon, authenticated;
grant select (id, name, registration_number, contact_person, email,
  areas, programs, status, created_at, operations_version,
  verification_revision, logo_path, logo_updated_at, settings_version)
  on public.organizations to authenticated;

create function public.organization_contact_detail(p_org uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare o public.organizations;
begin
  if not app_private.org_settings_access(p_org) then
    raise exception 'Organization administration required';
  end if;
  select * into o from public.organizations where id = p_org;
  if not found then raise exception 'Organization not found'; end if;
  return jsonb_build_object(
    'id', o.id,
    'contact_person', o.contact_person,
    'email', o.email,
    'phone', o.phone,
    'address', o.address,
    'registration_number', o.registration_number
  );
end;$$;
revoke all on function public.organization_contact_detail(uuid)
  from public, anon, authenticated;
grant execute on function public.organization_contact_detail(uuid)
  to authenticated;

-- G3: exact attendance GPS columns are RPC-only (tiered + audited).
revoke all on public.assignment_session_locations
  from public, anon, authenticated;
grant select (id, session_id, event_type, permission_state, quality,
  captured_at, received_at, coordinates_redacted_at)
  on public.assignment_session_locations to authenticated;

-- G4: operating areas/programs follow organization visibility.
alter policy areas_read on public.organization_areas
  using (
    app_private.is_active()
    and exists (
      select 1 from public.organizations o
      where o.id = organization_areas.organization_id
        and (
          o.status = 'active'
          or app_private.can_manage_ngos()
          or exists (
            select 1 from public.organization_memberships m
            where m.organization_id = o.id
              and m.user_id = auth.uid()
              and m.status = 'active'
          )
        )
    )
  );
alter policy programs_read on public.organization_programs
  using (
    app_private.is_active()
    and exists (
      select 1 from public.organizations o
      where o.id = organization_programs.organization_id
        and (
          o.status = 'active'
          or app_private.can_manage_ngos()
          or exists (
            select 1 from public.organization_memberships m
            where m.organization_id = o.id
              and m.user_id = auth.uid()
              and m.status = 'active'
          )
        )
    )
  );
