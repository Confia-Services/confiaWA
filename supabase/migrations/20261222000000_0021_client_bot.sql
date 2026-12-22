-- 0021 · what the client bot needs (hito 3, spec claude/confia-cliente-spec-v1.md §2).
--   · requests can record demand without offer ("sin_oferta" before an address or a time exists) and carry the zone.
--   · WhatsApp identities are stored the way Meta sends them (digits, no "+"), so lookups from the webhook are exact.
--   · two read helpers for the bot: offer_pros (is there anyone for this zone + service?) and bookable_days (which of the
--     next days have a free start, in one call instead of one available_starts call per day).
--   · consent version and terms link live in settings (text pending from the lawyer, spec §8).

-- ---------------------------------------------------------------------------------------------
-- requests: zone, demand without offer, notify flag
-- ---------------------------------------------------------------------------------------------
alter table requests add column zone_id uuid references zones(id);
update requests r set zone_id = a.zone_id from client_addresses a where a.id = r.address_id and r.zone_id is null;
alter table requests alter column zone_id set not null;

alter table requests alter column address_id drop not null;
alter table requests alter column requested_at drop not null;
alter table requests add constraint requests_shape check (
  status = 'sin_oferta' or (address_id is not null and requested_at is not null)
);
alter table requests add column notify_when_open boolean not null default false;
create index requests_demand_idx on requests (zone_id, service_id) where status = 'sin_oferta';

-- ---------------------------------------------------------------------------------------------
-- identities: Meta's wa_id has no "+"; clients.phone and pros.phone keep E.164 with "+"
-- ---------------------------------------------------------------------------------------------
create or replace function trg_client_wa_identity() returns trigger
language plpgsql set search_path = public as $$
begin
  insert into client_identities(client_id, channel, external_id) values (new.id, 'whatsapp', ltrim(new.phone, '+'))
  on conflict (client_id, channel) do update set external_id = excluded.external_id;
  return new;
end $$;
update client_identities set external_id = ltrim(external_id, '+') where channel = 'whatsapp' and external_id like '+%';

create or replace function resolve_job_for_message(p_channel channel, p_line wa_line, p_external_id text)
returns table (job_id uuid, blocked block_reason)
language plpgsql stable set search_path = public as $$
declare ext text := case when p_channel = 'whatsapp' then ltrim(p_external_id, '+') else p_external_id end;
begin
  if p_line = 'pros' then
    return query
      select j.id, null::block_reason
      from jobs j join pros p on p.id = j.pro_id
      where ltrim(p.phone, '+') = ext and j.status in ('activo', 'aceptado')
      order by case j.status when 'activo' then 0 else 1 end, j.scheduled_at
      limit 1;
  else
    return query
      select j.id, null::block_reason
      from jobs j
      join requests r on r.id = j.request_id
      join client_identities ci on ci.client_id = r.client_id and ci.channel = p_channel and ci.external_id = ext
      where j.status in ('activo', 'aceptado', 'esperando_cliente')
      order by case j.status when 'activo' then 0 when 'aceptado' then 1 else 2 end, j.scheduled_at
      limit 1;
  end if;
  if not found then
    return query select null::uuid, 'fuera_de_job'::block_reason;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------
-- bot helpers
-- ---------------------------------------------------------------------------------------------

-- Verified pros in a zone that offer a service. 0 → "todavía no tenemos profesionales de X en Y".
create or replace function offer_pros(p_zone uuid, p_service uuid) returns int
language sql stable set search_path = public as $$
  select count(distinct p.id)::int
  from pros p
  join pro_services ps on ps.pro_id = p.id and ps.service_id = p_service and ps.active
  where p.status = 'verificada' and p.deleted_at is null and p.zone_id = p_zone;
$$;

-- For each of the next p_days days from p_from: how many bookable starts there are (0 rows for days without any).
create or replace function bookable_days(p_zone uuid, p_service uuid, p_from date, p_days int default 7, p_pro uuid default null)
returns table (day date, starts int)
language sql stable set search_path = public as $$
  select d::date, (select count(*)::int from available_starts(p_zone, p_service, d::date, p_pro))
  from generate_series(p_from, p_from + (p_days - 1), interval '1 day') d
  where exists (select 1 from available_starts(p_zone, p_service, d::date, p_pro))
  order by 1;
$$;

-- Categories the client menu shows (spec §2.3): active, not under legal review, with at least one verified pro
-- offering one of its services in an active zone.
create or replace function menu_categories()
returns table (id uuid, slug text, name text)
language sql stable set search_path = public as $$
  select c.id, c.slug, c.name
  from categories c
  where c.active and not c.legal_hold
    and exists (
      select 1
      from services s
      join pro_services ps on ps.service_id = s.id and ps.active
      join pros p on p.id = ps.pro_id and p.status = 'verificada' and p.deleted_at is null
      join zones z on z.id = p.zone_id and z.active
      where s.category_id = c.id and s.active)
  order by c.name;
$$;

grant execute on function offer_pros(uuid, uuid), bookable_days(uuid, uuid, date, int, uuid), menu_categories() to service_role;

-- ---------------------------------------------------------------------------------------------
-- settings
-- ---------------------------------------------------------------------------------------------
insert into settings (key, value, note) values
  ('consent_version', '"2026-12-v1"', 'stored in clients.consent_version when the client accepts (text pending, spec §8)'),
  ('terms_url',       '""',           'link shown with the consent message; empty = no link yet')
on conflict (key) do update set value = excluded.value, note = excluded.note;
