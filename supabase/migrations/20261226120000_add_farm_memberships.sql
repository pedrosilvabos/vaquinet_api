create table if not exists public.farm_memberships (
  user_id uuid not null references auth.users(id) on delete cascade,
  farm_id uuid not null references public.farms(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, farm_id)
);

alter table public.farm_memberships enable row level security;

-- Memberships are provisioned by trusted operators/service role only. Users
-- may read their own memberships; the API uses its service-role client for
-- authorization checks after verifying the Supabase session.
revoke all on public.farm_memberships from anon, authenticated;
grant select on public.farm_memberships to authenticated;
grant all on public.farm_memberships to service_role;

drop policy if exists farm_memberships_select_self on public.farm_memberships;
create policy farm_memberships_select_self
  on public.farm_memberships
  for select
  to authenticated
  using (user_id = auth.uid());
