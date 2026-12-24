alter table public.base_status
  add column producer_namespace text,
  add column event_key text,
  add column payload_digest text,
  add column observed_at timestamptz,
  add column battery_mv integer,
  add column battery_percent smallint;

alter table public.base_status
  add constraint base_status_event_fields_valid
  check (
    (
      producer_namespace is null
      and event_key is null
      and payload_digest is null
      and observed_at is null
      and battery_mv is null
      and battery_percent is null
    )
    or
    (
      producer_namespace is not null
      and length(trim(producer_namespace)) > 0
      and event_key is not null
      and length(trim(event_key)) > 0
      and payload_digest is not null
      and payload_digest ~ '^sha256:[0-9a-f]{64}$'
      and observed_at is not null
      and battery_mv is not null
      and battery_mv between 0 and 10000
      and (battery_percent is null or battery_percent between 0 and 100)
    )
  );

-- A non-partial unique index is required for PostgREST on_conflict inference.
-- PostgreSQL permits multiple NULL pairs, so legacy rows remain unaffected.
create unique index base_status_base_producer_event_key_uidx
  on public.base_status (base_id, producer_namespace, event_key);

create index base_status_base_observed_at_idx
  on public.base_status (base_id, observed_at desc, id desc)
  where observed_at is not null;

-- Base-status access is mediated by the API; no Flutter or other direct
-- Supabase consumer was found. Keep the existing service-role API access.
revoke all on public.base_status from public, anon, authenticated;
grant all on public.base_status to service_role;

create table public.api_token_base_access (
  api_token_id uuid not null references public.api_tokens(id) on delete cascade,
  base_id text not null references public.bases(id) on delete cascade,
  primary key (api_token_id, base_id)
);

create index api_token_base_access_base_id_idx
  on public.api_token_base_access (base_id);

-- Only the API's existing service-role client may read this authorization map.
-- Provision mappings through a trusted administrative path, not this API.
alter table public.api_token_base_access enable row level security;
revoke all on public.api_token_base_access from public, anon, authenticated;
grant select on public.api_token_base_access to service_role;
