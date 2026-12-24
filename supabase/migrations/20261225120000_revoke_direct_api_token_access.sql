-- API token records are consumed by the server API only. Remove direct
-- PostgREST access for client roles while preserving server-side access.
revoke all privileges on table public.api_tokens
  from public, anon, authenticated;

grant all privileges on table public.api_tokens to service_role;
