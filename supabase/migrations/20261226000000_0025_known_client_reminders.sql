-- 0025 · known client, pro progress ("en camino" / "llegué") and reminders (hito 7, spec §2.13, §6)
--
--   · client_last_order(client)      → what she ordered last time (service, address, pro if rated ≥ 4), for "Lo mismo de la vez pasada"
--   · jobs.on_way_at / arrived_at    → the pro says "en camino" / "llegué"; pro_job_progress(job, step) stamps them (punctuality, internal)
--   · job_card gains on_way_at / arrived_at
--   · reminders: jobs.reminder_sent_at / rating_reminder_sent_at; reminders_due() lists what the app must send now;
--     reminder_mark_sent(job, kind) stamps it. Sent by the same tick as the dispatcher (/api/dispatch/tick).
--
-- Settings: cita_reminder_hours (2) — reminder N h before the start, never before 07:30 local: earlier ones move to the
-- evening before at 19:30. rating_reminder_hours (12, from 0020) — one nudge before the 24 h auto-close.

insert into settings (key, value, note) values
  ('cita_reminder_hours', '2', 'appointment reminder N h before the start; before 07:30 it goes the evening before at 19:30')
on conflict (key) do update set value = excluded.value, note = excluded.note;

-- ---------------------------------------------------------------------------------------------
-- known client: her last order
-- ---------------------------------------------------------------------------------------------
create or replace function client_last_order(p_client uuid)
returns table (
  job_id uuid, closed_at timestamptz,
  service_id uuid, service_slug text, service_name text, price numeric, duration_min int, requires_advance_booking boolean,
  category_id uuid, category_name text,
  zone_id uuid, zone_name text, zone_slug text,
  address_id uuid, address_line text,
  pro_id uuid, pro_slug text, pro_name text, pro_score int
)
language sql stable set search_path = public as $$
  select j.id, j.closed_at,
         s.id, s.slug, s.name, s.reference_price, coalesce(s.duration_min, 60)::int, s.requires_advance_booking,
         c.id, c.name,
         z.id, z.name, z.slug,
         a.id, a.line,
         -- the pro only when she is still bookable and the client rated her 4 or 5 (spec §2.13)
         case when p.status = 'verificada' and p.deleted_at is null and rt.score >= 4 then p.id end,
         case when p.status = 'verificada' and p.deleted_at is null and rt.score >= 4 then p.slug end,
         case when p.status = 'verificada' and p.deleted_at is null and rt.score >= 4 then p.display_name end,
         rt.score
  from jobs j
  join requests r on r.id = j.request_id
  join services s on s.id = r.service_id
  join categories c on c.id = s.category_id
  join zones z on z.id = r.zone_id
  left join client_addresses a on a.id = r.address_id
  join pros p on p.id = j.pro_id
  left join ratings rt on rt.job_id = j.id and rt.direction = 'cliente_a_pro'
  where r.client_id = p_client
    and j.status in ('cerrado', 'en_disputa')
    and s.active and c.active and not c.legal_hold and z.active
  order by coalesce(j.closed_at, j.completed_at, j.scheduled_at) desc
  limit 1;
$$;

-- ---------------------------------------------------------------------------------------------
-- pro progress: en camino / llegué (the client hears it; the timestamps feed punctuality)
-- ---------------------------------------------------------------------------------------------
alter table jobs add column on_way_at timestamptz;
alter table jobs add column arrived_at timestamptz;

-- returns ok | already | not_open
create or replace function pro_job_progress(p_job uuid, p_step text) returns text
language plpgsql set search_path = public as $$
declare j jobs%rowtype;
begin
  select * into j from jobs where id = p_job for update;
  if j.id is null or j.status not in ('aceptado', 'activo') then return 'not_open'; end if;
  if p_step = 'en_camino' then
    if j.on_way_at is not null then return 'already'; end if;
    update jobs set on_way_at = now() where id = p_job;
  elsif p_step = 'llego' then
    if j.arrived_at is not null then return 'already'; end if;
    update jobs set arrived_at = now(), on_way_at = coalesce(on_way_at, now()) where id = p_job;
  else
    raise exception 'pro_job_progress: unknown step %', p_step;
  end if;
  return 'ok';
end $$;

-- ---------------------------------------------------------------------------------------------
-- reminders
-- ---------------------------------------------------------------------------------------------
alter table jobs add column reminder_sent_at timestamptz;
alter table jobs add column rating_reminder_sent_at timestamptz;

-- When the appointment reminder is due: N h before, but never before 07:30 local → the evening before at 19:30.
create or replace function reminder_due_at(p_scheduled timestamptz) returns timestamptz
language sql stable set search_path = public as $$
  with d as (
    select p_scheduled - make_interval(hours => setting_int('cita_reminder_hours', 2)) as due
  )
  select case
    when (due at time zone 'America/Santo_Domingo')::time < time '07:30'
      then (((due at time zone 'America/Santo_Domingo')::date - 1) + time '19:30') at time zone 'America/Santo_Domingo'
    else due end
  from d;
$$;

-- kind: 'cita' (to both lines) | 'rating' (to the client). One row per job and kind, oldest first.
create or replace function reminders_due()
returns table (kind text, job_id uuid, scheduled_at timestamptz, service_name text,
               pro_phone text, pro_name text, client_wa text, client_name text, address_line text)
language sql stable set search_path = public as $$
  select x.kind, j.id, j.scheduled_at, s.name, p.phone, p.display_name, ci.external_id, c.first_name, a.line
  from jobs j
  cross join lateral (
    select 'cita'::text as kind
    where j.status in ('aceptado', 'activo') and j.reminder_sent_at is null
      and j.scheduled_at > now()
      and reminder_due_at(j.scheduled_at) <= now()
      and j.created_at < reminder_due_at(j.scheduled_at)          -- booked after the reminder time: nothing to remind
    union all
    select 'rating'
    where j.status = 'esperando_cliente' and j.rating_reminder_sent_at is null
      and j.completed_at + make_interval(hours => setting_int('rating_reminder_hours', 12)) <= now()
      and j.completed_at + make_interval(hours => setting_int('client_close_hours', 24)) > now()
      and not exists (select 1 from ratings rt where rt.job_id = j.id and rt.direction = 'cliente_a_pro')
  ) x
  join requests r on r.id = j.request_id
  join services s on s.id = r.service_id
  join pros p on p.id = j.pro_id
  join clients c on c.id = r.client_id
  left join client_identities ci on ci.client_id = c.id and ci.channel = 'whatsapp'
  left join client_addresses a on a.id = r.address_id
  order by j.scheduled_at
  limit 50;
$$;

create or replace function reminder_mark_sent(p_job uuid, p_kind text) returns void
language sql set search_path = public as $$
  update jobs set reminder_sent_at        = case when p_kind = 'cita'   then now() else reminder_sent_at end,
                  rating_reminder_sent_at = case when p_kind = 'rating' then now() else rating_reminder_sent_at end
   where id = p_job;
$$;

-- ---------------------------------------------------------------------------------------------
-- job_card with the progress marks
-- ---------------------------------------------------------------------------------------------
drop function job_card(uuid, uuid, uuid, boolean);
create or replace function job_card(p_job uuid default null, p_client uuid default null, p_pro uuid default null, p_closed boolean default false)
returns table (
  job_id uuid, status job_status, scheduled_at timestamptz, duration_min int,
  request_id uuid, service_name text, price numeric, notes text,
  pro_id uuid, pro_phone text, pro_name text, pro_photo_url text, pro_rating numeric, pro_rating_count bigint, pro_jobs_closed bigint,
  client_id uuid, client_wa text, client_name text, address_line text, zone_name text,
  photos int, completed_at timestamptz, closed_at timestamptz, guarantee_until date, rated_by_client boolean, rated_by_pro boolean,
  on_way_at timestamptz, arrived_at timestamptz
)
language sql stable set search_path = public as $$
  select j.id, j.status, j.scheduled_at, j.duration_min,
         r.id, s.name, s.reference_price, r.notes,
         p.id, p.phone, p.display_name, p.photo_url, st.avg_rating, st.rating_count, st.jobs_closed,
         c.id, ci.external_id, c.first_name, a.line, z.name,
         (select count(*)::int from job_photos ph where ph.job_id = j.id),
         j.completed_at, j.closed_at, j.guarantee_until,
         exists (select 1 from ratings x where x.job_id = j.id and x.direction = 'cliente_a_pro'),
         exists (select 1 from ratings x where x.job_id = j.id and x.direction = 'pro_a_cliente'),
         j.on_way_at, j.arrived_at
  from jobs j
  join requests r on r.id = j.request_id
  join services s on s.id = r.service_id
  join pros p on p.id = j.pro_id
  join pro_stats st on st.pro_id = p.id
  join clients c on c.id = r.client_id
  left join client_identities ci on ci.client_id = c.id and ci.channel = 'whatsapp'
  left join client_addresses a on a.id = r.address_id
  join zones z on z.id = r.zone_id
  where case
    when p_job is not null then j.id = p_job
    when p_pro is not null then j.pro_id = p_pro and j.status in ('aceptado', 'activo')
    when p_client is not null and not p_closed then r.client_id = p_client and j.status in ('aceptado', 'activo', 'esperando_cliente')
    when p_client is not null and p_closed then r.client_id = p_client and j.status in ('esperando_cliente', 'cerrado', 'en_disputa')
                                               and (j.guarantee_until is null or j.guarantee_until >= current_date)
    else false end
  order by case when p_closed then 0 else case j.status when 'activo' then 0 when 'aceptado' then 1 else 2 end end,
           case when p_closed then coalesce(j.completed_at, j.scheduled_at) end desc,
           j.scheduled_at
  limit 1;
$$;

grant execute on function
  client_last_order(uuid), pro_job_progress(uuid, text), reminder_due_at(timestamptz), reminders_due(), reminder_mark_sent(uuid, text),
  job_card(uuid, uuid, uuid, boolean)
to service_role;
