-- P0 security boundary: application data is accessed by the API service role.
-- Farmers may read only their own membership rows and the farms referenced by
-- those memberships. Device identity remains enforced by API token mappings.
-- This migration must be reviewed and applied before a protected API release;
-- it is intentionally prepared locally only.

do $$
declare
  target record;
begin
  for target in
    select n.nspname, c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind in ('r', 'p')
       and c.relname <> 'spatial_ref_sys'
  loop
    execute format('alter table %I.%I enable row level security', target.nspname, target.relname);
    execute format('revoke all on table %I.%I from public, anon, authenticated', target.nspname, target.relname);
    execute format('grant all on table %I.%I to service_role', target.nspname, target.relname);
  end loop;
end $$;

-- Farmers need only their membership rows and the matching farm names for
-- farm selection. The API still performs authorization independently.
grant select on public.farm_memberships to authenticated;
drop policy if exists farm_memberships_select_self on public.farm_memberships;
create policy farm_memberships_select_self on public.farm_memberships
  for select to authenticated using (user_id = auth.uid());

grant select on public.farms to authenticated;
drop policy if exists farms_select_member on public.farms;
create policy farms_select_member on public.farms
  for select to authenticated using (
    exists (
      select 1 from public.farm_memberships membership
       where membership.farm_id = farms.id and membership.user_id = auth.uid()
    )
  );

-- These views are owner-context on this deployment. Do not expose them through
-- PostgREST; API queries use the service-role client after authorization.
revoke all on public.latest_node_events from public, anon, authenticated;
revoke all on public.latest_node_behavior from public, anon, authenticated;
revoke all on public.latest_animal_activity_baseline from public, anon, authenticated;
grant select on public.latest_node_events to service_role;
grant select on public.latest_node_behavior to service_role;
grant select on public.latest_animal_activity_baseline to service_role;

-- Remove direct RPC paths that bypass API tenant checks.
revoke all on function public.attribute_node_event_animal() from public, anon, authenticated;
revoke all on function public.upsert_node_gps_config(text, text, boolean, integer, integer, bigint, integer, integer) from public, anon, authenticated;
revoke all on function public.upsert_fence_geojson(uuid, uuid, text, jsonb, jsonb, integer) from public, anon, authenticated;
revoke all on function public.upsert_fence_latlon(uuid, uuid, text, jsonb, jsonb, integer) from public, anon, authenticated;
revoke all on function public.get_fence_geojson_by_id(uuid) from public, anon, authenticated;
revoke all on function public.get_fences_geojson(uuid) from public, anon, authenticated;
revoke all on function public.is_inside_fence(uuid, double precision, double precision) from public, anon, authenticated;
revoke all on function public.nearest_fence(uuid, double precision, double precision) from public, anon, authenticated;

grant execute on function public.upsert_node_gps_config(text, text, boolean, integer, integer, bigint, integer, integer) to service_role;
grant execute on function public.upsert_fence_geojson(uuid, uuid, text, jsonb, jsonb, integer) to service_role;
grant execute on function public.upsert_fence_latlon(uuid, uuid, text, jsonb, jsonb, integer) to service_role;
grant execute on function public.get_fence_geojson_by_id(uuid) to service_role;
grant execute on function public.get_fences_geojson(uuid) to service_role;
grant execute on function public.is_inside_fence(uuid, double precision, double precision) to service_role;
grant execute on function public.nearest_fence(uuid, double precision, double precision) to service_role;
