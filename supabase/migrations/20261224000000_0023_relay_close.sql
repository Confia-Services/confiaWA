-- 0023 · relay and closing (hito 5, spec claude/confia-cliente-spec-v1.md §2.10–2.12).
--   · msg_type gains the media kinds WhatsApp delivers (video, document, sticker, contacts).
--   · job_card(job | client | pro, closed): one card for everything the bots say about an appointment, now with photos,
--     completion, guarantee and who has rated. By pro → her open job. closed=true → the client's most recent job still
--     under guarantee (for `cuenta` / `problema` after the close).
--   · pro_mark_ready(job): `listo` → esperando_cliente, or why not ('no_photos', 'not_open').
--   · pro_delay_job(job, at): `voy tarde, 3:30` moves the start; an overlap is reported, not raised.
--   · open_dispute(job, by, reason): `problema` inside the 7-day guarantee; 'expired' / 'already' otherwise.
--   · trg_job_status / trg_job_status_after without the en_cola branch (0020 removed the queue).

alter type msg_type add value if not exists 'video';
alter type msg_type add value if not exists 'document';
alter type msg_type add value if not exists 'sticker';
alter type msg_type add value if not exists 'contacts';

-- ---------------------------------------------------------------------------------------------
-- job transitions without the queue
-- ---------------------------------------------------------------------------------------------
create or replace function trg_job_status() returns trigger
language plpgsql set search_path = public as $$
declare allowed boolean;
begin
  if old.status = new.status then return new; end if;

  allowed := case old.status
    when 'aceptado'           then new.status in ('activo', 'cancelado')
    when 'activo'             then new.status in ('esperando_cliente', 'cancelado')
    when 'esperando_cliente'  then new.status in ('cerrado')
    when 'cerrado'            then new.status in ('en_disputa')
    when 'en_disputa'         then new.status in ('cerrado')
    else false end;
  if not allowed then
    raise exception 'job %: transition % → % not allowed', old.id, old.status, new.status;
  end if;

  if new.status = 'esperando_cliente' then
    if not exists (select 1 from job_photos where job_id = new.id) then
      raise exception 'job %: at least one photo required before listo', new.id;
    end if;
    new.completed_at := coalesce(new.completed_at, now());
  end if;

  if new.status = 'cerrado' and old.status = 'esperando_cliente' then
    new.closed_at := coalesce(new.closed_at, now());
    new.guarantee_until := (new.closed_at + make_interval(days => setting_int('guarantee_days', 7)))::date;
  end if;

  if new.status = 'en_disputa' and (old.guarantee_until is null or old.guarantee_until < current_date) then
    raise exception 'job %: guarantee expired', old.id;
  end if;

  if new.status = 'cancelado' and new.cancelled_by is null then
    raise exception 'job %: cancelled_by required', old.id;
  end if;
  return new;
end $$;

create or replace function trg_job_status_after() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.status = new.status then return new; end if;
  insert into job_events (job_id, from_status, to_status, actor) values (new.id, old.status, new.status, 'sistema');
  if new.status = 'cancelado' then
    update requests set status = 'abierta' where id = new.request_id and status = 'asignada';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------------------------
-- the appointment card, for both lines and after the close
-- ---------------------------------------------------------------------------------------------
drop function if exists job_card(uuid, uuid);

create or replace function job_card(p_job uuid default null, p_client uuid default null, p_pro uuid default null, p_closed boolean default false)
returns table (
  job_id uuid, status job_status, scheduled_at timestamptz, duration_min int,
  request_id uuid, service_name text, price numeric, notes text,
  pro_id uuid, pro_phone text, pro_name text, pro_photo_url text, pro_rating numeric, pro_rating_count bigint, pro_jobs_closed bigint,
  client_id uuid, client_wa text, client_name text, address_line text, zone_name text,
  photos int, completed_at timestamptz, closed_at timestamptz, guarantee_until date, rated_by_client boolean, rated_by_pro boolean
)
language sql stable set search_path = public as $$
  select j.id, j.status, j.scheduled_at, j.duration_min,
         r.id, s.name, s.reference_price, r.notes,
         p.id, p.phone, p.display_name, p.photo_url, st.avg_rating, st.rating_count, st.jobs_closed,
         c.id, ci.external_id, c.first_name, a.line, z.name,
         (select count(*)::int from job_photos ph where ph.job_id = j.id),
         j.completed_at, j.closed_at, j.guarantee_until,
         exists (select 1 from ratings x where x.job_id = j.id and x.direction = 'cliente_a_pro'),
         exists (select 1 from ratings x where x.job_id = j.id and x.direction = 'pro_a_cliente')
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

-- ---------------------------------------------------------------------------------------------
-- what the pro does: listo, voy tarde
-- ---------------------------------------------------------------------------------------------
create or replace function pro_mark_ready(p_job uuid) returns text
language plpgsql set search_path = public as $$
declare st job_status;
begin
  select status into st from jobs where id = p_job for update;
  if st is null or st not in ('aceptado', 'activo') then return 'not_open'; end if;
  begin
    update jobs set status = 'esperando_cliente' where id = p_job;
  exception when raise_exception then
    if sqlerrm like '%photo%' then return 'no_photos'; end if;
    raise;
  end;
  return 'ok';
end $$;

create or replace function pro_delay_job(p_job uuid, p_at timestamptz) returns text
language plpgsql set search_path = public as $$
declare st job_status;
begin
  select status into st from jobs where id = p_job for update;
  if st is null or st not in ('aceptado', 'activo') then return 'not_open'; end if;
  begin
    update jobs set scheduled_at = p_at where id = p_job;
  exception when exclusion_violation then
    return 'overlap';
  end;
  return 'ok';
end $$;

-- ---------------------------------------------------------------------------------------------
-- problema (§2.12): a dispute inside the guarantee
-- ---------------------------------------------------------------------------------------------
create or replace function open_dispute(p_job uuid, p_by dispute_party, p_reason text) returns text
language plpgsql set search_path = public as $$
declare j jobs%rowtype;
begin
  select * into j from jobs where id = p_job for update;
  if j.id is null or j.status not in ('cerrado', 'en_disputa') then return 'not_closed'; end if;
  if j.status = 'en_disputa' then return 'already'; end if;
  if j.guarantee_until is null or j.guarantee_until < current_date then return 'expired'; end if;
  insert into disputes (job_id, opened_by, reason) values (p_job, p_by, p_reason);
  return 'ok';
end $$;

grant execute on function
  job_card(uuid, uuid, uuid, boolean), pro_mark_ready(uuid), pro_delay_job(uuid, timestamptz), open_dispute(uuid, dispute_party, text)
to service_role;
