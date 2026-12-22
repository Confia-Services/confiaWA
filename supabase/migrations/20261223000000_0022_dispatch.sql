-- 0022 · dispatch (hito 4, spec claude/confia-cliente-spec-v1.md §4, §2.9, §2.11).
--   · requests: when dispatch started, which timed client messages went out, and a pause while the client answers.
--   · dispatch_offers.slot_at: the start an offer was for, so a rescheduled request can ask the same pros again.
--   · dispatch_candidates / alternative_slots read requests.zone_id (0021); a pro with an offer pending elsewhere is skipped.
--   · dispatch_pending(): everything the orchestrator needs about the open requests, in one call.
--   · dispatch_next_offer(request): one offer at a time per request; nothing while one is pending.
--   · pro_offer_reply(pro, text): the pro's sí/no resolves her pending offer; sí creates the job; a race is reported, not raised.
--   · jobs: one live job per request (cancelled ones no longer block a reopened request).
--   · job_card(job | client): what the confirmation and the client's "cita" state show.
--   · set_availability / clear_availability: the pro declares blocks from the chat ("disponible mañana 9 a 1").
--   · cancel_job_by_client(job): §2.11, with the late flag and the request closed (not reopened).
--   · cron_dispatch_tick(): pg_cron → pg_net → POST /api/dispatch/tick every minute; url and secret live in Vault
--     (names dispatch_tick_url, dispatch_secret). Without them, or outside Supabase, it does nothing.

-- ---------------------------------------------------------------------------------------------
-- requests: dispatch bookkeeping
-- ---------------------------------------------------------------------------------------------
alter table requests
  add column dispatch_started_at     timestamptz,
  add column dispatch_update_sent_at timestamptz,
  add column dispatch_alt_sent_at    timestamptz,
  add column dispatch_paused         boolean not null default false;   -- waiting for the client (preferred pro said no)

create index requests_dispatch_idx on requests (status) where status in ('abierta', 'despachando');

-- An offer is for a start. When the client moves to another start, the same pros can be asked again.
alter table dispatch_offers add column slot_at timestamptz;
update dispatch_offers o set slot_at = r.requested_at from requests r where r.id = o.request_id and o.slot_at is null;

-- One question per pro per start (was per request).
alter table dispatch_offers drop constraint dispatch_offers_request_id_pro_id_key;
create unique index dispatch_offers_one_per_slot on dispatch_offers (request_id, pro_id, slot_at);

create or replace function trg_offer_slot() returns trigger language plpgsql as $$
begin
  if new.slot_at is null then
    select requested_at into new.slot_at from requests where id = new.request_id;
  end if;
  return new;
end $$;
create trigger offer_slot before insert on dispatch_offers for each row execute function trg_offer_slot();

-- One live job per request. The old unique key counted cancelled jobs too, so a request reopened after a
-- cancellation could never be assigned again.
alter table jobs drop constraint jobs_request_id_key;
create unique index jobs_one_live_per_request on jobs (request_id) where status <> 'cancelado';

-- ---------------------------------------------------------------------------------------------
-- candidates and alternatives on requests.zone_id
-- ---------------------------------------------------------------------------------------------
create or replace function dispatch_candidates(p_request uuid)
returns table (pro_id uuid, wave offer_wave, avg_rating numeric, median_response_min double precision, rank int)
language sql stable set search_path = public as $$
  with rq as (
    select r.id, r.service_id, r.requested_at, r.preferred_pro_id, r.zone_id, coalesce(s.duration_min, 60) as dur
    from requests r
    join services s on s.id = r.service_id
    where r.id = p_request
  ),
  cands as (
    select p.id as pro_id, st.avg_rating, st.median_response_min,
           (p.id = rq.preferred_pro_id) as preferred,
           coalesce(st.jobs_closed, 0) < setting_int('newcomer_jobs', 5) as newcomer
    from pros p
    join rq on true
    join pro_services ps on ps.pro_id = p.id and ps.service_id = rq.service_id and ps.active
    join pro_stats st on st.pro_id = p.id
    where p.status = 'verificada' and p.deleted_at is null
      and p.zone_id = rq.zone_id
      and exists (select 1 from availability_blocks b
                  where b.pro_id = p.id and b.starts_at <= rq.requested_at and b.ends_at >= rq.requested_at + make_interval(mins => rq.dur))
      and not exists (select 1 from jobs j
                      where j.pro_id = p.id and j.status <> 'cancelado'
                        and tstzrange(j.scheduled_at, j.ends_at)
                         && tstzrange(rq.requested_at, rq.requested_at + make_interval(mins => rq.dur)))
      and not exists (select 1 from dispatch_offers o where o.request_id = rq.id and o.pro_id = p.id and o.slot_at is not distinct from rq.requested_at)
      -- one question at a time per pro: skip her while another request waits for her sí/no
      and not exists (select 1 from dispatch_offers o where o.pro_id = p.id and o.response is null and o.expires_at > now())
  ),
  grouped as (
    select *, row_number() over (partition by newcomer order by avg_rating desc nulls last, median_response_min asc nulls last) as k
    from cands
  ),
  positioned as (
    select *, case when newcomer then 3 * k else k + (k - 1) / 2 end as pos from grouped
  )
  select pro_id, 'libre'::offer_wave, avg_rating, median_response_min,
         row_number() over (order by preferred desc, pos)::int as rank
  from positioned;
$$;

create or replace function alternative_slots(p_request uuid)
returns table (starts_at timestamptz, free_pros int)
language sql stable set search_path = public as $$
  with rq as (
    select r.requested_at, r.service_id, r.zone_id from requests r where r.id = p_request
  ),
  days as (
    select d::date as d
    from generate_series((now() at time zone 'America/Santo_Domingo')::date, (now() at time zone 'America/Santo_Domingo')::date + 3, interval '1 day') d
  )
  select s.starts_at, s.free_pros
  from rq, days, lateral available_starts(rq.zone_id, rq.service_id, days.d) s
  where s.starts_at <> rq.requested_at
  order by abs(extract(epoch from s.starts_at - rq.requested_at))
  limit 6;
$$;

-- ---------------------------------------------------------------------------------------------
-- what the orchestrator reads
-- ---------------------------------------------------------------------------------------------
create or replace function dispatch_pending(p_request uuid default null)
returns table (
  request_id uuid, status request_status, created_at timestamptz,
  client_id uuid, client_wa text, client_name text,
  service_id uuid, service_name text, price numeric, duration_min int,
  zone_id uuid, zone_name text, zone_slug text, address_line text, notes text,
  requested_at timestamptz,
  preferred_pro_id uuid, preferred_pro_name text,
  dispatch_started_at timestamptz, update_sent_at timestamptz, alt_sent_at timestamptz, paused boolean,
  offers_sent int, offer_pending boolean
)
language sql stable set search_path = public as $$
  select r.id, r.status, r.created_at,
         c.id, ci.external_id, c.first_name,
         s.id, s.name, s.reference_price, coalesce(s.duration_min, 60)::int,
         z.id, z.name, z.slug, a.line, r.notes,
         r.requested_at,
         r.preferred_pro_id, pp.display_name,
         r.dispatch_started_at, r.dispatch_update_sent_at, r.dispatch_alt_sent_at, r.dispatch_paused,
         (select count(*)::int from dispatch_offers o where o.request_id = r.id and o.slot_at is not distinct from r.requested_at),
         exists (select 1 from dispatch_offers o where o.request_id = r.id and o.response is null and o.expires_at > now())
  from requests r
  join clients c on c.id = r.client_id
  left join client_identities ci on ci.client_id = c.id and ci.channel = 'whatsapp'
  join services s on s.id = r.service_id
  join zones z on z.id = r.zone_id
  left join client_addresses a on a.id = r.address_id
  left join pros pp on pp.id = r.preferred_pro_id
  where r.status in ('abierta', 'despachando')
    and r.requested_at is not null
    and (p_request is null or r.id = p_request)
  order by r.created_at;
$$;

-- One offer at a time per request. Marks the request 'despachando' and stamps dispatch_started_at the first time.
-- Returns the new offer with the pro's contact, or nothing (offer pending, paused, closed, or no candidate left).
create or replace function dispatch_next_offer(p_request uuid)
returns table (offer_id uuid, pro_id uuid, pro_phone text, pro_name text, rank int, expires_at timestamptz)
language plpgsql set search_path = public as $$
declare r requests%rowtype; c record; o dispatch_offers%rowtype;
begin
  select * into r from requests where id = p_request for update;
  if r.id is null or r.status not in ('abierta', 'despachando') or r.requested_at is null then return; end if;

  update requests set status = 'despachando', dispatch_started_at = coalesce(dispatch_started_at, now())
   where id = p_request and (status <> 'despachando' or dispatch_started_at is null);

  if r.dispatch_paused then return; end if;
  if exists (select 1 from dispatch_offers where request_id = p_request and response is null and dispatch_offers.expires_at > now()) then return; end if;

  select * into c from dispatch_candidates(p_request) dc order by dc.rank limit 1;
  if c.pro_id is null then return; end if;

  insert into dispatch_offers (request_id, pro_id, rank, wave, expires_at, slot_at)
  values (p_request, c.pro_id,
          (select count(*) + 1 from dispatch_offers d where d.request_id = p_request and d.slot_at is not distinct from r.requested_at),
          c.wave, now() + make_interval(mins => setting_int('offer_ttl_min', 5)), r.requested_at)
  returning * into o;

  return query select o.id, o.pro_id, p.phone, p.display_name, o.rank::int, o.expires_at from pros p where p.id = o.pro_id;
end $$;

-- The pro answers her pending offer. 'none' = she has no offer waiting (the text is a command, not an answer).
-- 'invalida' leaves the offer pending so she can still say sí or no. 'sí' creates the job; if the slot was taken
-- meanwhile ('overlap') or the request closed ('request_closed'), the offer stays answered and the caller moves on.
create or replace function pro_offer_reply(p_pro uuid, p_raw text)
returns table (outcome text, offer_id uuid, request_id uuid, job_id uuid)
language plpgsql set search_path = public as $$
declare o dispatch_offers%rowtype; r offer_response; j uuid; rs request_status;
begin
  select * into o from dispatch_offers d
   where d.pro_id = p_pro and d.response is null and d.expires_at > now()
   order by d.sent_at desc limit 1 for update;
  if o.id is null then
    return query select 'none'::text, null::uuid, null::uuid, null::uuid; return;
  end if;

  r := parse_offer_reply(p_raw);
  if r = 'invalida' then
    return query select 'invalida'::text, o.id, o.request_id, null::uuid; return;
  end if;
  perform answer_offer(o.id, p_raw);
  if r = 'no' then
    return query select 'no'::text, o.id, o.request_id, null::uuid; return;
  end if;

  select status into rs from requests where id = o.request_id for update;
  if rs not in ('abierta', 'despachando') then
    return query select 'request_closed'::text, o.id, o.request_id, null::uuid; return;
  end if;
  begin
    insert into jobs (request_id, pro_id, offer_id) values (o.request_id, o.pro_id, o.id) returning id into j;
  exception
    when exclusion_violation then
      return query select 'overlap'::text, o.id, o.request_id, null::uuid; return;
    when unique_violation then
      return query select 'request_closed'::text, o.id, o.request_id, null::uuid; return;
  end;
  update requests set dispatch_paused = false where id = o.request_id;
  return query select 'job'::text, o.id, o.request_id, j;
end $$;

-- The appointment as both sides see it. By job, or the client's next open appointment.
create or replace function job_card(p_job uuid default null, p_client uuid default null)
returns table (
  job_id uuid, status job_status, scheduled_at timestamptz, duration_min int,
  request_id uuid, service_name text, price numeric, notes text,
  pro_id uuid, pro_phone text, pro_name text, pro_photo_url text, pro_rating numeric, pro_rating_count bigint, pro_jobs_closed bigint,
  client_id uuid, client_wa text, client_name text, address_line text, zone_name text
)
language sql stable set search_path = public as $$
  select j.id, j.status, j.scheduled_at, j.duration_min,
         r.id, s.name, s.reference_price, r.notes,
         p.id, p.phone, p.display_name, p.photo_url, st.avg_rating, st.rating_count, st.jobs_closed,
         c.id, ci.external_id, c.first_name, a.line, z.name
  from jobs j
  join requests r on r.id = j.request_id
  join services s on s.id = r.service_id
  join pros p on p.id = j.pro_id
  join pro_stats st on st.pro_id = p.id
  join clients c on c.id = r.client_id
  left join client_identities ci on ci.client_id = c.id and ci.channel = 'whatsapp'
  left join client_addresses a on a.id = r.address_id
  join zones z on z.id = r.zone_id
  where (p_job is not null and j.id = p_job)
     or (p_job is null and p_client is not null and r.client_id = p_client and j.status in ('aceptado', 'activo', 'esperando_cliente'))
  order by case j.status when 'activo' then 0 when 'aceptado' then 1 else 2 end, j.scheduled_at
  limit 1;
$$;

-- ---------------------------------------------------------------------------------------------
-- availability from the chat
-- ---------------------------------------------------------------------------------------------
-- Declares a block, merging it with any block of hers it overlaps (so "9 a 1" then "12 a 3" ends as 9–15).
create or replace function set_availability(p_pro uuid, p_starts timestamptz, p_ends timestamptz, p_source availability_source default 'diaria')
returns availability_blocks
language plpgsql set search_path = public as $$
declare s timestamptz; e timestamptz; b availability_blocks%rowtype;
begin
  if p_ends <= p_starts then raise exception 'availability block must end after it starts'; end if;
  select least(p_starts, min(starts_at)), greatest(p_ends, max(ends_at)) into s, e
  from availability_blocks where pro_id = p_pro and tstzrange(starts_at, ends_at) && tstzrange(p_starts, p_ends);
  delete from availability_blocks where pro_id = p_pro and tstzrange(starts_at, ends_at) && tstzrange(p_starts, p_ends);
  insert into availability_blocks (pro_id, starts_at, ends_at, source) values (p_pro, s, e, p_source) returning * into b;
  return b;
end $$;

-- Removes her blocks on a local day. Appointments already accepted are untouched.
create or replace function clear_availability(p_pro uuid, p_day date) returns int
language plpgsql set search_path = public as $$
declare n int;
begin
  delete from availability_blocks where pro_id = p_pro and (starts_at at time zone 'America/Santo_Domingo')::date = p_day;
  get diagnostics n = row_count; return n;
end $$;

-- ---------------------------------------------------------------------------------------------
-- client cancellation (§2.11)
-- ---------------------------------------------------------------------------------------------
-- Cancels an accepted/active appointment on the client's behalf. The request is closed, not reopened (that
-- trigger branch is for pro-side cancellations). Late = closer than late_cancel_hours (internal signal).
create or replace function cancel_job_by_client(p_job uuid)
returns table (late boolean, pro_id uuid, pro_phone text, scheduled_at timestamptz)
language plpgsql set search_path = public as $$
declare j jobs%rowtype; is_late boolean;
begin
  select * into j from jobs where id = p_job and status in ('aceptado', 'activo') for update;
  if j.id is null then return; end if;
  is_late := j.scheduled_at - now() < make_interval(hours => setting_int('late_cancel_hours', 2));
  update jobs set status = 'cancelado', cancelled_by = 'cliente', cancel_reason = 'cancelada por la clienta' where id = p_job;
  update job_events set actor = 'cliente', note = case when is_late then 'cancelación tardía' end
   where job_id = p_job and to_status = 'cancelado' and note is null;
  update requests set status = 'cancelada' where id = j.request_id;
  return query select is_late, j.pro_id, p.phone, j.scheduled_at from pros p where p.id = j.pro_id;
end $$;

-- ---------------------------------------------------------------------------------------------
-- the tick: Supabase calls the app every minute
-- ---------------------------------------------------------------------------------------------
do $$ begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net;   -- its objects live in schema net
  end if;
end $$;

create or replace function cron_dispatch_tick() returns void
language plpgsql set search_path = public as $$
declare url text; secret text;
begin
  if to_regnamespace('vault') is null or to_regnamespace('net') is null then return; end if;
  execute 'select (select decrypted_secret from vault.decrypted_secrets where name = ''dispatch_tick_url''),'
       || '       (select decrypted_secret from vault.decrypted_secrets where name = ''dispatch_secret'')'
    into url, secret;
  if url is null or secret is null then return; end if;
  execute 'select net.http_post(url := $1, headers := $2, body := $3, timeout_milliseconds := 8000)'
    using url, jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || secret), '{}'::jsonb;
end $$;

select cron.schedule('dispatch-tick', '* * * * *', 'select cron_dispatch_tick()');

-- ---------------------------------------------------------------------------------------------
-- grants (0017: nothing is callable by default)
-- ---------------------------------------------------------------------------------------------
grant execute on function
  dispatch_pending(uuid), dispatch_next_offer(uuid), pro_offer_reply(uuid, text), job_card(uuid, uuid),
  set_availability(uuid, timestamptz, timestamptz, availability_source), clear_availability(uuid, date),
  cancel_job_by_client(uuid), cron_dispatch_tick()
to service_role;
