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
revoke all on public.farm_memberships from public, anon, authenticated;
grant select on public.farm_memberships to authenticated;
grant all on public.farm_memberships to service_role;

drop policy if exists farm_memberships_select_self on public.farm_memberships;
create policy farm_memberships_select_self
  on public.farm_memberships
  for select
  to authenticated
  using (user_id = auth.uid());

-- Explicit operation scopes for administrative/service API tokens.
-- Token-to-Base authorization continues to use api_token_base_access.
-- No scopes are granted automatically; trusted provisioning must assign only
-- the operations required by a service identity.
create table if not exists public.api_token_scopes (
  api_token_id uuid not null references public.api_tokens(id) on delete cascade,
  scope text not null check (scope ~ '^[a-z][a-z0-9:_-]{1,79}$'),
  created_at timestamptz not null default now(),
  primary key (api_token_id, scope)
);

alter table public.api_token_scopes enable row level security;
revoke all on public.api_token_scopes from public, anon, authenticated;
grant all on public.api_token_scopes to service_role;


-- Farm membership grants read access by default. Farm-level configuration and
-- fence mutations require an explicit operator-assigned farm_admin role.
alter table public.farm_memberships
  add column if not exists role text not null default 'member';

alter table public.farm_memberships
  drop constraint if exists farm_memberships_role_check;
alter table public.farm_memberships
  add constraint farm_memberships_role_check
  check (role in ('member', 'farm_admin'));

comment on column public.farm_memberships.role is
  'Farm permission: member (read/basic farmer actions) or farm_admin (farm configuration and fence management).';

-- A Base receives only contacts explicitly assigned to that Base. Existing
-- phonebook rows remain unassigned until a trusted operator maps them.
create table if not exists public.base_phonebook_access (
  base_id text not null references public.bases(id) on delete cascade,
  phonebook_id integer not null references public.phonebook(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (base_id, phonebook_id)
);

alter table public.base_phonebook_access enable row level security;
revoke all on public.base_phonebook_access from public, anon, authenticated;
grant all on public.base_phonebook_access to service_role;
