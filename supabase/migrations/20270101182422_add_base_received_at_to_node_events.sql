begin;

alter table public.node_events
  add column base_received_at timestamptz null,
  add column base_received_at_state text not null default 'legacy';

alter table public.node_events
  add constraint node_events_base_received_at_state_check
  check (
    (base_received_at_state = 'recorded' and base_received_at is not null)
    or
    (base_received_at_state in ('unavailable', 'legacy') and base_received_at is null)
  );

create index node_events_base_received_at_idx
  on public.node_events (node_id, base_received_at, id)
  where base_received_at_state = 'recorded';

create index node_events_legacy_created_at_idx
  on public.node_events (node_id, created_at, id)
  where base_received_at_state = 'legacy';

-- One function call is one PostgreSQL statement snapshot. It pages internally
-- in deterministic (anchor,id) order, returns an exact count, and never uses
-- offset pagination across independent HTTP requests where concurrent inserts
-- could shift rows between pages.
-- The current Node model emits at most 60 scores at 60-second intervals, but
-- both API ingestion paths accept legacy motion windows without a universal
-- score-count or interval ceiling. Keep the 131-minute candidate halo as a
-- conservative allowance for the supported current rolling endpoint; do not
-- treat it as a bound for arbitrary historical end times or payloads.
-- Candidate count and serialized response bytes are bounded before any JSON
-- aggregation, so the one-snapshot result has explicit resource ceilings.
create or replace function public.get_movement_timeline_events(
  p_node_id text,
  p_range_start timestamptz,
  p_range_end timestamptz
) returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  result jsonb;
  candidate_count integer := 0;
  candidate_response_bytes bigint := 1024;
  candidate_key record;
  candidate_row record;
begin
  if p_node_id is null or p_range_start is null or p_range_end is null
     or p_range_start > p_range_end then
    raise exception 'invalid movement timeline range';
  end if;
  if p_range_end - p_range_start > interval '7 days' then
    raise exception using errcode = 'P0001',
      message = 'movement_timeline_range_exceeded';
  end if;
  if p_range_end < statement_timestamp() - interval '5 minutes'
     or p_range_end > statement_timestamp() + interval '5 minutes' then
    raise exception using errcode = 'P0001',
      message = 'movement_timeline_end_not_current';
  end if;

  -- Read only indexed IDs for the bounded count. 3001 is a sentinel proving
  -- the result exceeds the accepted 3000-record ceiling; never count or build
  -- JSON for an unbounded candidate set.
  select count(*) into candidate_count
  from (
    select id
    from (
      (select id
       from public.node_events
       where node_id = p_node_id
         and base_received_at_state = 'recorded'
         and base_received_at >= p_range_start
         and base_received_at <= p_range_end + interval '131 minutes'
       limit 3001)
      union all
      (select id
       from public.node_events
       where node_id = p_node_id
         and base_received_at_state = 'legacy'
         and created_at >= p_range_start
         and created_at <= p_range_end + interval '131 minutes'
       limit 3001)
    ) as bounded_branches
    limit 3001
  ) as bounded_candidates;

  if candidate_count > 3000 then
    raise exception using errcode = 'P0001',
      message = 'movement_timeline_result_limit_exceeded';
  end if;

  -- Check each candidate's serialized item size without retaining an aggregate.
  -- Fetch IDs/anchors first, then one payload at a time; this keeps the check's
  -- working memory bounded even when accepted legacy JSON is large.
  for candidate_key in
    select anchor.id, anchor.sort_anchor
    from (
      select id, base_received_at as sort_anchor
      from public.node_events
      where node_id = p_node_id
        and base_received_at_state = 'recorded'
        and base_received_at >= p_range_start
        and base_received_at <= p_range_end + interval '131 minutes'
      union all
      select id, created_at as sort_anchor
      from public.node_events
      where node_id = p_node_id
        and base_received_at_state = 'legacy'
        and created_at >= p_range_start
        and created_at <= p_range_end + interval '131 minutes'
    ) as anchor
    order by anchor.sort_anchor, anchor.id
  loop
    select id, node_id, event_data, created_at, base_received_at,
           base_received_at_state
      into candidate_row
    from public.node_events
    where id = candidate_key.id;

    candidate_response_bytes := candidate_response_bytes
      + octet_length(jsonb_build_object(
          'id', candidate_row.id,
          'node_id', candidate_row.node_id,
          'event_data', candidate_row.event_data,
          'created_at', candidate_row.created_at,
          'base_received_at', candidate_row.base_received_at,
          'base_received_at_state', candidate_row.base_received_at_state
        )::text)::bigint + 128;
    if candidate_response_bytes > 8388608 then
      raise exception using errcode = 'P0001',
        message = 'movement_timeline_response_limit_exceeded';
    end if;
  end loop;

  with candidates as (
    select id, node_id, event_data, created_at, base_received_at,
           base_received_at_state,
           base_received_at as sort_anchor
    from public.node_events
    where node_id = p_node_id
      and base_received_at_state = 'recorded'
      and base_received_at >= p_range_start
      and base_received_at <= p_range_end + interval '131 minutes'
    union all
    select id, node_id, event_data, created_at, base_received_at,
           base_received_at_state,
           created_at as sort_anchor
    from public.node_events
    where node_id = p_node_id
      and base_received_at_state = 'legacy'
      and created_at >= p_range_start
      and created_at <= p_range_end + interval '131 minutes'
  ), numbered as (
    select row_number() over (order by sort_anchor, id) as row_number,
           id, node_id, event_data, created_at, base_received_at,
           base_received_at_state
    from candidates
  ), pages as (
    select ((row_number - 1) / 1000)::bigint as page_number,
           jsonb_agg(jsonb_build_object(
             'id', id,
             'node_id', node_id,
             'event_data', event_data,
             'created_at', created_at,
             'base_received_at', base_received_at,
             'base_received_at_state', base_received_at_state
           ) order by row_number) as rows
    from numbered
    group by ((row_number - 1) / 1000)::bigint
  )
  select jsonb_build_object(
    'total_count', (select count(*) from candidates),
    'pages', coalesce(
      (select jsonb_agg(jsonb_build_object('page', page_number, 'rows', rows)
                        order by page_number)
       from pages),
      '[]'::jsonb
    )
  ) into result;

  return result;
end;
$$;

revoke all on function public.get_movement_timeline_events(text, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.get_movement_timeline_events(text, timestamptz, timestamptz)
  to service_role;

commit;
