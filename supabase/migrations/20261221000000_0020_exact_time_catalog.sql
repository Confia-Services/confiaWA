-- 0020 · exact-time booking, availability blocks, catalog, no client veto, consent, payout accounts, zones by city.
-- Decided 21 dec 2026 (Javi). Spec: claude/confia-cliente-spec-v1.md §5. Supersedes franjas (manana/tarde/noche) and the pro queue.
-- All parameters live in settings (spec §1) and are provisional.

create extension if not exists btree_gist with schema extensions;

-- ---------------------------------------------------------------------------------------------
-- settings
-- ---------------------------------------------------------------------------------------------
create or replace function setting_text(p_key text, p_default text) returns text
language plpgsql stable set search_path = public as $$
begin
  return coalesce((select value #>> '{}' from settings where key = p_key), p_default);
end $$;

delete from settings where key in (
  'dispatch_sameday_update_min', 'dispatch_sameday_alt_min', 'dispatch_sameday_escalate_min',
  'dispatch_future_update_min', 'dispatch_future_alt_min', 'dispatch_future_escalate_at',
  'sameday_cutoff_tarde', 'sameday_cutoff_noche', 'queue_max');

insert into settings (key, value, note) values
  ('hours_first_start',     '"08:00"', 'earliest bookable start, local time (spec §1)'),
  ('hours_last_start',      '"18:30"', 'latest bookable start, local time — alternative 19:00 pending'),
  ('slot_step_min',         '30',      'grid step for bookable starts'),
  ('sameday_lead_min',      '90',      'same-day: only starts at least N min from now'),
  ('dispatch_update_min',   '10',      '"seguimos buscando" after N min without acceptance'),
  ('dispatch_alt_min',      '20',      'offer alternative starts after N min'),
  ('dispatch_escalate_min', '30',      'hand to the team after N min'),
  ('catalog_min_pros',      '3',       'verified pros (zone + service) needed to offer "Ver profesionales"'),
  ('newcomer_jobs',         '5',       'pros with fewer closed jobs are interleaved 1 of every 3 positions'),
  ('late_cancel_hours',     '2',       'client cancellation closer than N h is flagged as late (internal)'),
  ('rating_reminder_hours', '12',      'one reminder before the 24 h auto-close')
on conflict (key) do update set value = excluded.value, note = excluded.note;

update settings set value = '5', note = 'how long a dispatch offer waits for sí/no — provisional (was 30)' where key = 'offer_ttl_min';

-- ---------------------------------------------------------------------------------------------
-- zones: city + url slug (generated from the name, so existing seeds keep working)
-- ---------------------------------------------------------------------------------------------
alter table zones
  add column city text not null default 'Santo Domingo',
  add column slug text generated always as (
    regexp_replace(lower(translate(name, 'ÁÉÍÓÚÜÑáéíóúüñ', 'AEIOUUNaeiouun')), '[^a-z0-9]+', '-', 'g')
  ) stored;
create unique index zones_slug_key on zones (slug);

-- ---------------------------------------------------------------------------------------------
-- pros: public name and profile slug (assigned when the pro becomes verificada)
-- ---------------------------------------------------------------------------------------------
alter table pros add column slug text;
create unique index pros_slug_key on pros (slug);

-- "Ana Rodríguez Pérez" → "Ana R." (what clients see; the legal name stays internal)
create or replace function pro_public_name(p_display_name text) returns text
language sql immutable set search_path = public as $$
  select case
    when p_display_name is null then null
    when split_part(btrim(p_display_name), ' ', 2) = '' then split_part(btrim(p_display_name), ' ', 1)
    else split_part(btrim(p_display_name), ' ', 1) || ' ' || left(split_part(btrim(p_display_name), ' ', 2), 1) || '.'
  end;
$$;

create or replace function slugify(p_text text) returns text
language sql immutable set search_path = public as $$
  select btrim(regexp_replace(lower(translate(coalesce(p_text, ''), 'ÁÉÍÓÚÜÑáéíóúüñ', 'AEIOUUNaeiouun')), '[^a-z0-9]+', '-', 'g'), '-');
$$;

create or replace function trg_pro_slug() returns trigger
language plpgsql set search_path = public as $$
declare base text; candidate text; n int := 1;
begin
  if new.status = 'verificada' and new.slug is null then
    base := nullif(slugify(pro_public_name(new.display_name)), '');
    if base is null then base := 'pro'; end if;
    candidate := base;
    while exists (select 1 from pros where slug = candidate and id <> new.id) loop
      n := n + 1; candidate := base || '-' || n;
    end loop;
    new.slug := candidate;
  end if;
  return new;
end $$;
create trigger pros_slug before insert or update of status, display_name on pros for each row execute function trg_pro_slug();

-- ---------------------------------------------------------------------------------------------
-- clients: explicit consent (Ley 172-13)
-- ---------------------------------------------------------------------------------------------
alter table clients
  add column consent_version text,
  add column consent_at timestamptz;

-- ---------------------------------------------------------------------------------------------
-- pro_payout_accounts: where a client sends a tip. Sensitive; staff + service_role only.
-- ---------------------------------------------------------------------------------------------
create table pro_payout_accounts (
  pro_id uuid primary key references pros(id) on delete cascade,
  bank text not null,
  account_type text,
  account_number text not null,
  holder_name text not null,
  updated_at timestamptz not null default now()
);
alter table pro_payout_accounts enable row level security;
create policy staff_read on pro_payout_accounts for select to authenticated using (is_staff());
create policy staff_write on pro_payout_accounts for all to authenticated using (is_staff()) with check (is_staff());
create trigger pro_payout_accounts_updated_at before update on pro_payout_accounts for each row execute function set_updated_at();

-- ---------------------------------------------------------------------------------------------
-- availability: blocks of time instead of franjas
-- ---------------------------------------------------------------------------------------------
drop function if exists alternative_slots(uuid);      -- returned time_slot
drop table availability_slots;

create table availability_blocks (
  id uuid primary key default gen_random_uuid(),
  pro_id uuid not null references pros(id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  source availability_source not null default 'diaria',
  created_at timestamptz not null default now(),
  constraint availability_blocks_order check (ends_at > starts_at),
  constraint availability_blocks_no_overlap exclude using gist (
    pro_id extensions.gist_uuid_ops with =,
    tstzrange(starts_at, ends_at) with &&
  )
);
create index availability_blocks_starts_at_idx on availability_blocks (starts_at);
alter table availability_blocks enable row level security;
create policy staff_read on availability_blocks for select to authenticated using (is_staff());

-- ---------------------------------------------------------------------------------------------
-- requests: exact start instead of date + franja; where the client came from
-- ---------------------------------------------------------------------------------------------
alter table requests add column requested_at timestamptz;
update requests set requested_at = (requested_date + case requested_slot::text when 'manana' then time '09:00' when 'tarde' then time '14:00' else time '18:00' end) at time zone 'America/Santo_Domingo';
alter table requests alter column requested_at set not null;
alter table requests drop column requested_date, drop column requested_slot;
drop type time_slot;
alter table requests add column source_ref text;   -- wa.me prefill: 'pro:ana-r', 'ig', 'qr:torre-alba'
create index requests_requested_at_idx on requests (requested_at);

create or replace function request_is_sameday(p_request uuid) returns boolean
language sql stable set search_path = public as $$
  select (r.requested_at at time zone 'America/Santo_Domingo')::date = (now() at time zone 'America/Santo_Domingo')::date
  from requests r where r.id = p_request;
$$;

-- ---------------------------------------------------------------------------------------------
-- jobs: appointments with a duration; a pro cannot hold two that overlap. The queue is gone.
-- ---------------------------------------------------------------------------------------------
drop index jobs_one_active_per_pro;
alter table jobs add column duration_min int not null default 60;
alter table jobs add column ends_at timestamptz;        -- scheduled_at + duration; kept by trigger (timestamptz + interval is not immutable)
update jobs j set scheduled_at = r.requested_at from requests r where r.id = j.request_id and j.scheduled_at is null;
update jobs set ends_at = scheduled_at + make_interval(mins => duration_min);
alter table jobs alter column scheduled_at set not null;
alter table jobs alter column ends_at set not null;
alter table jobs add constraint jobs_no_overlap exclude using gist (
  pro_id extensions.gist_uuid_ops with =,
  tstzrange(scheduled_at, ends_at) with &&
) where (status <> 'cancelado');
create index jobs_scheduled_at_idx on jobs (scheduled_at);

-- Fires after jobs_insert_rules (alphabetical order of BEFORE triggers), so start and duration are already set.
create or replace function trg_job_times() returns trigger
language plpgsql set search_path = public as $$
begin
  new.ends_at := new.scheduled_at + make_interval(mins => new.duration_min);
  return new;
end $$;
create trigger jobs_times before insert or update of scheduled_at, duration_min on jobs for each row execute function trg_job_times();

-- A job needs the pro's sí only (the client chose or delegated before asking). Start and duration come from the request.
create or replace function trg_job_insert() returns trigger
language plpgsql set search_path = public as $$
declare o dispatch_offers%rowtype; r requests%rowtype;
begin
  select * into o from dispatch_offers where id = new.offer_id;
  if o.id is null or o.response is distinct from 'si' then
    raise exception 'job requires an offer with response = si (offer %)', new.offer_id;
  end if;
  if o.pro_id <> new.pro_id or o.request_id <> new.request_id then
    raise exception 'job pro/request do not match offer %', new.offer_id;
  end if;
  if not exists (select 1 from pros where id = new.pro_id and status = 'verificada' and deleted_at is null) then
    raise exception 'pro % is not verificada', new.pro_id;
  end if;
  select * into r from requests where id = new.request_id;
  new.scheduled_at := coalesce(new.scheduled_at, r.requested_at);
  new.duration_min := coalesce((select duration_min from services where id = r.service_id), new.duration_min, 60);
  new.status := 'aceptado';
  return new;
end $$;

-- Which job an incoming message belongs to: the active chat first, then the soonest accepted appointment.
create or replace function resolve_job_for_message(p_channel channel, p_line wa_line, p_external_id text)
returns table (job_id uuid, blocked block_reason)
language plpgsql stable set search_path = public as $$
begin
  if p_line = 'pros' then
    return query
      select j.id, null::block_reason
      from jobs j join pros p on p.id = j.pro_id
      where p.phone = p_external_id and j.status in ('activo', 'aceptado')
      order by case j.status when 'activo' then 0 else 1 end, j.scheduled_at
      limit 1;
  else
    return query
      select j.id, null::block_reason
      from jobs j
      join requests r on r.id = j.request_id
      join client_identities ci on ci.client_id = r.client_id and ci.channel = p_channel and ci.external_id = p_external_id
      where j.status in ('activo', 'aceptado', 'esperando_cliente')
      order by case j.status when 'activo' then 0 when 'aceptado' then 1 else 2 end, j.scheduled_at
      limit 1;
  end if;
  if not found then
    return query select null::uuid, 'fuera_de_job'::block_reason;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------
-- bookable starts, candidates, alternatives, catalog
-- ---------------------------------------------------------------------------------------------

-- Starts a client can pick for a zone + service + day: at least one verified pro offers the service,
-- has a block covering the whole service and no overlapping appointment. p_pro narrows to one pro ("con Ana").
create or replace function available_starts(p_zone uuid, p_service uuid, p_date date, p_pro uuid default null)
returns table (starts_at timestamptz, free_pros int)
language sql stable set search_path = public as $$
  with cfg as (
    select setting_text('hours_first_start', '08:00')::time as first_start,
           setting_text('hours_last_start',  '18:30')::time as last_start,
           setting_int('slot_step_min', 30)                 as step,
           setting_int('sameday_lead_min', 90)              as lead,
           coalesce((select duration_min from services where id = p_service), 60) as dur
  ),
  grid as (
    select (t at time zone 'America/Santo_Domingo') as starts_at
    from cfg, generate_series((p_date + cfg.first_start)::timestamp, (p_date + cfg.last_start)::timestamp, make_interval(mins => cfg.step)) t
  )
  select g.starts_at, count(p.id)::int as free_pros
  from grid g
  cross join cfg
  join pros p on p.status = 'verificada' and p.deleted_at is null and p.zone_id = p_zone and (p_pro is null or p.id = p_pro)
  join pro_services ps on ps.pro_id = p.id and ps.service_id = p_service and ps.active
  where g.starts_at >= now() + make_interval(mins => cfg.lead)
    and exists (select 1 from availability_blocks b
                where b.pro_id = p.id and b.starts_at <= g.starts_at and b.ends_at >= g.starts_at + make_interval(mins => cfg.dur))
    and not exists (select 1 from jobs j
                    where j.pro_id = p.id and j.status <> 'cancelado'
                      and tstzrange(j.scheduled_at, j.ends_at)
                       && tstzrange(g.starts_at, g.starts_at + make_interval(mins => cfg.dur)))
  group by g.starts_at
  having count(p.id) > 0
  order by g.starts_at;
$$;

-- Ordered candidates for a request. Preferred pro first; then newcomers (< newcomer_jobs closed) take every third
-- position so they get work; within each group rating desc, response time asc.
create or replace function dispatch_candidates(p_request uuid)
returns table (pro_id uuid, wave offer_wave, avg_rating numeric, median_response_min double precision, rank int)
language sql stable set search_path = public as $$
  with rq as (
    select r.id, r.service_id, r.requested_at, r.preferred_pro_id, a.zone_id, coalesce(s.duration_min, 60) as dur
    from requests r
    join client_addresses a on a.id = r.address_id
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
      and not exists (select 1 from dispatch_offers o where o.request_id = rq.id and o.pro_id = p.id)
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

-- Other starts (next 3 days) with a free pro for the same zone + service, closest to the requested time first.
create or replace function alternative_slots(p_request uuid)
returns table (starts_at timestamptz, free_pros int)
language sql stable set search_path = public as $$
  with rq as (
    select r.requested_at, r.service_id, a.zone_id
    from requests r join client_addresses a on a.id = r.address_id where r.id = p_request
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

-- Does this zone + service have enough verified pros to let the client choose?
create or replace function catalog_enabled(p_zone uuid, p_service uuid) returns boolean
language sql stable set search_path = public as $$
  select count(distinct p.id) >= setting_int('catalog_min_pros', 3)
  from pros p
  join pro_services ps on ps.pro_id = p.id and ps.service_id = p_service and ps.active
  where p.status = 'verificada' and p.deleted_at is null and p.zone_id = p_zone;
$$;

-- The catalog page: verified pros for a zone + service. No face photo here (spec §0.6); work photos only.
-- Order: available that day first, newcomers interleaved 1 of 3, rating desc, response time asc.
create or replace function catalog_pros(p_zone uuid, p_service uuid, p_date date)
returns table (pro_id uuid, slug text, public_name text, certified boolean, avg_rating numeric, rating_count bigint,
               jobs_closed bigint, next_starts json, portfolio_3 json, rank int)
language sql stable set search_path = public as $$
  with base as (
    select p.id, p.slug, pro_public_name(p.display_name) as public_name, pp.certified, pp.avg_rating, pp.rating_count,
           pp.jobs_closed, pp.median_response_min,
           (select coalesce(json_agg(a.starts_at order by a.starts_at), '[]'::json)
              from (select s.starts_at from available_starts(p_zone, p_service, p_date, p.id) s limit 3) a) as next_starts,
           (select coalesce(json_agg(t.url), '[]'::json)
              from (select url from portfolio_items where pro_id = p.id and status = 'aprobada' order by created_at desc limit 3) t) as portfolio_3
    from pros p
    join pro_public_profile pp on pp.id = p.id
    join pro_services ps on ps.pro_id = p.id and ps.service_id = p_service and ps.active
    where p.zone_id = p_zone
  ),
  flagged as (
    select *, json_array_length(next_starts) > 0 as available,
           coalesce(jobs_closed, 0) < setting_int('newcomer_jobs', 5) as newcomer
    from base
  ),
  grouped as (
    select *, row_number() over (partition by available, newcomer order by avg_rating desc nulls last, median_response_min asc nulls last) as k
    from flagged
  ),
  positioned as (
    select *, case when newcomer then 3 * k else k + (k - 1) / 2 end as pos from grouped
  )
  select id, slug, public_name, certified, avg_rating, rating_count, jobs_closed, next_starts, portfolio_3,
         row_number() over (order by available desc, pos)::int as rank
  from positioned;
$$;

-- ---------------------------------------------------------------------------------------------
-- grants (0016/0017: nothing is callable by default; the scripts use service_role)
-- ---------------------------------------------------------------------------------------------
grant execute on function
  setting_text(text, text), pro_public_name(text), slugify(text),
  available_starts(uuid, uuid, date, uuid), dispatch_candidates(uuid), alternative_slots(uuid),
  catalog_enabled(uuid, uuid), catalog_pros(uuid, uuid, date),
  request_is_sameday(uuid), resolve_job_for_message(channel, wa_line, text)
to service_role;
