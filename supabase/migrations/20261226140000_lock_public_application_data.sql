-- P0 security boundary: application data is accessed by the API service role.
-- Farmers may read only their own membership rows and the farms referenced by
-- those memberships. Device identity remains enforced by API token mappings.
-- Apply only after the protected API has deployed successfully and its
-- service-role access has been verified. This migration is intentionally
-- prepared locally; it must not precede the protected API deployment.

alter table public.nodes enable row level security;
revoke all on table public.nodes from public, anon, authenticated;
grant all on table public.nodes to service_role;

alter table public.bases enable row level security;
revoke all on table public.bases from public, anon, authenticated;
grant all on table public.bases to service_role;

alter table public.node_events enable row level security;
revoke all on table public.node_events from public, anon, authenticated;
grant all on table public.node_events to service_role;

alter table public.alerts enable row level security;
revoke all on table public.alerts from public, anon, authenticated;
grant all on table public.alerts to service_role;

alter table public.orders enable row level security;
revoke all on table public.orders from public, anon, authenticated;
grant all on table public.orders to service_role;

alter table public.farms enable row level security;
revoke all on table public.farms from public, anon, authenticated;
grant all on table public.farms to service_role;

alter table public.fences enable row level security;
revoke all on table public.fences from public, anon, authenticated;
grant all on table public.fences to service_role;

alter table public.device_tokens enable row level security;
revoke all on table public.device_tokens from public, anon, authenticated;
grant all on table public.device_tokens to service_role;

alter table public.phonebook enable row level security;
revoke all on table public.phonebook from public, anon, authenticated;
grant all on table public.phonebook to service_role;

alter table public.base_configs enable row level security;
revoke all on table public.base_configs from public, anon, authenticated;
grant all on table public.base_configs to service_role;

alter table public.api_tokens enable row level security;
revoke all on table public.api_tokens from public, anon, authenticated;
grant all on table public.api_tokens to service_role;

alter table public.base_status enable row level security;
revoke all on table public.base_status from public, anon, authenticated;
grant all on table public.base_status to service_role;

alter table public.accel_calibration_sessions enable row level security;
revoke all on table public.accel_calibration_sessions from public, anon, authenticated;
grant all on table public.accel_calibration_sessions to service_role;

alter table public.accel_calibration_chunks enable row level security;
revoke all on table public.accel_calibration_chunks from public, anon, authenticated;
grant all on table public.accel_calibration_chunks to service_role;

alter table public.behavior_features enable row level security;
revoke all on table public.behavior_features from public, anon, authenticated;
grant all on table public.behavior_features to service_role;

alter table public.behavior_observations enable row level security;
revoke all on table public.behavior_observations from public, anon, authenticated;
grant all on table public.behavior_observations to service_role;

alter table public.node_gps_config enable row level security;
revoke all on table public.node_gps_config from public, anon, authenticated;
grant all on table public.node_gps_config to service_role;

alter table public.base_collar_registry enable row level security;
revoke all on table public.base_collar_registry from public, anon, authenticated;
grant all on table public.base_collar_registry to service_role;

alter table public.animals enable row level security;
revoke all on table public.animals from public, anon, authenticated;
grant all on table public.animals to service_role;

alter table public.animal_node_assignments enable row level security;
revoke all on table public.animal_node_assignments from public, anon, authenticated;
grant all on table public.animal_node_assignments to service_role;

alter table public.activity_baselines enable row level security;
revoke all on table public.activity_baselines from public, anon, authenticated;
grant all on table public.activity_baselines to service_role;

alter table public.activity_baseline_assessments enable row level security;
revoke all on table public.activity_baseline_assessments from public, anon, authenticated;
grant all on table public.activity_baseline_assessments to service_role;

alter table public.animal_management_events enable row level security;
revoke all on table public.animal_management_events from public, anon, authenticated;
grant all on table public.animal_management_events to service_role;

alter table public.animal_management_event_animals enable row level security;
revoke all on table public.animal_management_event_animals from public, anon, authenticated;
grant all on table public.animal_management_event_animals to service_role;

alter table public.api_token_base_access enable row level security;
revoke all on table public.api_token_base_access from public, anon, authenticated;
grant all on table public.api_token_base_access to service_role;

alter table public.farm_memberships enable row level security;
revoke all on table public.farm_memberships from public, anon, authenticated;
grant all on table public.farm_memberships to service_role;

alter table public.api_token_scopes enable row level security;
revoke all on table public.api_token_scopes from public, anon, authenticated;
grant all on table public.api_token_scopes to service_role;

alter table public.base_phonebook_access enable row level security;
revoke all on table public.base_phonebook_access from public, anon, authenticated;
grant all on table public.base_phonebook_access to service_role;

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
