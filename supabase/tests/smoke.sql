-- Smoke test for the booking model (0020/0021): three fictitious verified pros, availability blocks, bookable starts,
-- catalog order, dispatch, overlap protection, relay routing, demand without offer and WhatsApp identities. Runs inside a transaction and rolls back,
-- so the catalog fingerprint printed by run_local.sh is unaffected.
begin;

-- Pin "now" so expectations are deterministic: tomorrow at 10:00 Santo Domingo.
create temp table t (k text primary key, v text);
insert into t values ('tz', 'America/Santo_Domingo');
insert into t values ('d1', ((now() at time zone 'America/Santo_Domingo')::date + 1)::text);
create or replace function pg_temp.sd(p_time text) returns timestamptz language sql stable as $$
  select ((select v from t where k = 'd1')::date + p_time::time) at time zone 'America/Santo_Domingo';
$$;

-- fixtures ----------------------------------------------------------------------------------
insert into auth.users (id, email) values ('00000000-0000-0000-0000-00000000aaaa', 'qa@example.test') on conflict (id) do nothing;
insert into staff (id, name, role) values ('00000000-0000-0000-0000-00000000aaaa', 'QA', 'verificador')
  on conflict (id) do nothing;

create temp table fx as
select * from (values
  ('11111111-1111-1111-1111-111111111111'::uuid, '+18090000101', '00100000001', 'Ana Rodríguez'),
  ('22222222-2222-2222-2222-222222222222'::uuid, '+18090000102', '00100000002', 'Bea Pérez'),
  ('33333333-3333-3333-3333-333333333333'::uuid, '+18090000103', '00100000003', 'Carla Gómez')
) as v(id, phone, cedula, display_name);

insert into pros (id, phone, cedula, display_name, zone_id)
select id, phone, cedula, display_name, '21053102-d6ed-428c-a567-1f73eac07130' from fx;           -- Naco

insert into pro_categories (pro_id, category_id, status, verified_at)
select id, '79455e90-d7e7-4d3b-b7ff-0ee8ed0b81dc', 'verificada', now() from fx;                    -- Uñas
insert into pro_services (pro_id, service_id)
select id, 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688' from fx;                                          -- Manicure, 60 min
insert into identity_checks (pro_id, provider, provider_session_id, cedula_match, face_match, liveness, result)
select id, 'didit', 'sess-' || id, true, true, true, 'aprobado' from fx;
insert into background_checks (pro_id, pgr_code, issued_at, result, verified_by, verified_at)
select id, 'PGR-' || id, current_date - 10, 'sin_antecedentes', '00000000-0000-0000-0000-00000000aaaa', now() from fx;
insert into "references" (pro_id, name, phone, status, recommends)
select id, 'Ref ' || n, '+1809000020' || n, 'verificada', true from fx, generate_series(1, 2) n;
insert into portfolio_items (pro_id, category_id, url, status)
select id, '79455e90-d7e7-4d3b-b7ff-0ee8ed0b81dc', 'https://x/' || id || '/' || n, 'aprobada' from fx, generate_series(1, 3) n;

update pros set status = 'verificada' where id in (select id from fx);

do $$ begin
  assert (select count(*) from pros where status = 'verificada' and slug is not null) = 3, 'three verified pros with slugs';
  assert (select slug from pros where display_name = 'Ana Rodríguez') = 'ana-r', 'slug from public name';
  assert pro_public_name('Ana Rodríguez Pérez') = 'Ana R.', 'public name';
  assert (select slug from zones where name = 'Bella Vista') = 'bella-vista', 'zone slug generated';
end $$;

-- availability blocks: Ana 09–13, Bea 09–18, Carla none --------------------------------------
insert into availability_blocks (pro_id, starts_at, ends_at) values
  ('11111111-1111-1111-1111-111111111111', pg_temp.sd('09:00'), pg_temp.sd('13:00')),
  ('22222222-2222-2222-2222-222222222222', pg_temp.sd('09:00'), pg_temp.sd('18:00'));

do $$ begin
  begin
    insert into availability_blocks (pro_id, starts_at, ends_at) values ('11111111-1111-1111-1111-111111111111', pg_temp.sd('12:00'), pg_temp.sd('14:00'));
    raise exception 'overlapping block was accepted';
  exception when exclusion_violation then null; end;
end $$;

-- bookable starts --------------------------------------------------------------------------------
do $$
declare zone uuid := '21053102-d6ed-428c-a567-1f73eac07130'; svc uuid := 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688'; d date := (select v from t where k = 'd1')::date;
begin
  assert (select free_pros from available_starts(zone, svc, d) where starts_at = pg_temp.sd('09:00')) = 2, '09:00 → Ana and Bea';
  assert (select free_pros from available_starts(zone, svc, d) where starts_at = pg_temp.sd('12:00')) = 2, '12:00 → Ana (ends 13:00) and Bea';
  assert (select free_pros from available_starts(zone, svc, d) where starts_at = pg_temp.sd('12:30')) = 1, '12:30 → only Bea (Ana would end 13:30)';
  assert (select max(starts_at) from available_starts(zone, svc, d)) = pg_temp.sd('17:00'), 'last start where a 60-min manicure fits Bea''s block';
  assert not exists (select 1 from available_starts(zone, svc, d) where starts_at < pg_temp.sd('08:00')), 'nothing before hours_first_start';
  assert (select count(*) from available_starts(zone, svc, d, '33333333-3333-3333-3333-333333333333')) = 0, 'Carla has no blocks';
  assert catalog_enabled(zone, svc), '3 verified pros ≥ catalog_min_pros';
  assert (select public_name from catalog_pros(zone, svc, d) where rank = 1) in ('Ana R.', 'Bea P.'), 'available pros rank first';
  assert (select public_name from catalog_pros(zone, svc, d) where rank = 3) = 'Carla G.', 'unavailable pro ranks last';
  assert (select json_array_length(next_starts) from catalog_pros(zone, svc, d) where public_name = 'Ana R.') = 3, 'three next starts';
  assert (select json_array_length(portfolio_3) from catalog_pros(zone, svc, d) where public_name = 'Ana R.') = 3, 'three work photos';
end $$;

-- a client books tomorrow 10:00 ---------------------------------------------------------------
insert into clients (id, phone, first_name, consent_version, consent_at)
  values ('aaaaaaaa-0000-0000-0000-000000000001', '+18090000301', 'María', 'v1', now());
insert into client_addresses (id, client_id, zone_id, line) values
  ('aaaaaaaa-0000-0000-0000-000000000011', 'aaaaaaaa-0000-0000-0000-000000000001', '21053102-d6ed-428c-a567-1f73eac07130', 'Calle 1 #2');
insert into requests (id, client_id, service_id, zone_id, address_id, requested_at, source_ref) values
  ('bbbbbbbb-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688',
   '21053102-d6ed-428c-a567-1f73eac07130', 'aaaaaaaa-0000-0000-0000-000000000011', pg_temp.sd('10:00'), 'pro:ana-r');

do $$ begin
  assert (select external_id from client_identities where client_id = 'aaaaaaaa-0000-0000-0000-000000000001' and channel = 'whatsapp') = '18090000301', 'wa identity stored without +';
  assert offer_pros('21053102-d6ed-428c-a567-1f73eac07130', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688') = 3, 'three verified pros offer manicure in Naco';
  assert offer_pros('15051504-b1fb-4f7d-8717-997b4f4142d6', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688') = 0, 'nobody in Piantini';
  assert (select array_agg(slug) from menu_categories()) = array['unas'], 'menu shows only categories with a verified pro';
  assert (select count(*) from bookable_days('21053102-d6ed-428c-a567-1f73eac07130', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688', (select v from t where k = 'd1')::date, 7)) = 1, 'only tomorrow has blocks';
  assert (select starts from bookable_days('21053102-d6ed-428c-a567-1f73eac07130', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688', (select v from t where k = 'd1')::date, 7)) = (select count(*) from available_starts('21053102-d6ed-428c-a567-1f73eac07130', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688', (select v from t where k = 'd1')::date)), 'bookable_days counts match available_starts';
end $$;

do $$ begin
  assert (select count(*) from dispatch_candidates('bbbbbbbb-0000-0000-0000-000000000001')) = 2, 'Ana and Bea are candidates, Carla is not';
  assert request_is_sameday('bbbbbbbb-0000-0000-0000-000000000001') = false, 'tomorrow is not same-day';
end $$;

-- preferred pro goes first
update requests set preferred_pro_id = '22222222-2222-2222-2222-222222222222' where id = 'bbbbbbbb-0000-0000-0000-000000000001';
do $$ begin
  assert (select pro_id from dispatch_candidates('bbbbbbbb-0000-0000-0000-000000000001') where rank = 1) = '22222222-2222-2222-2222-222222222222', 'preferred pro ranks first';
end $$;

-- offer → sí → job ---------------------------------------------------------------------------
insert into dispatch_offers (id, request_id, pro_id, rank, expires_at) values
  ('cccccccc-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 1,
   now() + make_interval(mins => setting_int('offer_ttl_min', 5)));
do $$ begin
  assert answer_offer('cccccccc-0000-0000-0000-000000000001', 'dale') = 'si', 'pro accepts';
end $$;
insert into jobs (id, request_id, pro_id, offer_id) values
  ('dddddddd-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000001', '22222222-2222-2222-2222-222222222222', 'cccccccc-0000-0000-0000-000000000001');

do $$
declare j jobs%rowtype;
begin
  select * into j from jobs where id = 'dddddddd-0000-0000-0000-000000000001';
  assert j.status = 'aceptado', 'no queue: job is aceptado';
  assert j.scheduled_at = pg_temp.sd('10:00'), 'scheduled_at = requested_at';
  assert j.duration_min = 60, 'duration from the service';
  assert (select status from requests where id = j.request_id) = 'asignada', 'request assigned';
  -- Bea is now busy 10:00–11:00: starts from 09:30 to 10:30 lose her
  assert (select free_pros from available_starts('21053102-d6ed-428c-a567-1f73eac07130', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688', (select v from t where k = 'd1')::date) where starts_at = pg_temp.sd('10:30')) = 1, 'Bea busy at 10:30';
  assert (select job_id from resolve_job_for_message('whatsapp', 'pros', '18090000102')) = j.id, 'pro message (wa_id without +) routes to her appointment';
  assert (select job_id from resolve_job_for_message('whatsapp', 'pros', '+18090000102')) = j.id, 'E.164 form routes too';
  assert (select blocked from resolve_job_for_message('whatsapp', 'pros', '18090000103')) = 'fuera_de_job', 'pro without job is blocked';
  assert (select job_id from resolve_job_for_message('whatsapp', 'clientes', '18090000301')) = j.id, 'client message routes to her appointment';
end $$;

-- a second job for Bea that overlaps must be refused by the exclusion constraint -------------------
insert into clients (id, phone, first_name) values ('aaaaaaaa-0000-0000-0000-000000000002', '+18090000302', 'Laura');
insert into client_addresses (id, client_id, zone_id, line) values
  ('aaaaaaaa-0000-0000-0000-000000000012', 'aaaaaaaa-0000-0000-0000-000000000002', '21053102-d6ed-428c-a567-1f73eac07130', 'Calle 3 #4');
insert into requests (id, client_id, service_id, zone_id, address_id, requested_at) values
  ('bbbbbbbb-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000002', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688',
   '21053102-d6ed-428c-a567-1f73eac07130', 'aaaaaaaa-0000-0000-0000-000000000012', pg_temp.sd('10:30'));
do $$ begin
  assert (select array_agg(pro_id) from dispatch_candidates('bbbbbbbb-0000-0000-0000-000000000002')) = array['11111111-1111-1111-1111-111111111111'::uuid], 'only Ana is free at 10:30';
end $$;
insert into dispatch_offers (id, request_id, pro_id, rank, expires_at, response, responded_at) values
  ('cccccccc-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 9, now() + interval '5 min', 'si', now());
do $$ begin
  begin
    insert into jobs (request_id, pro_id, offer_id) values ('bbbbbbbb-0000-0000-0000-000000000002', '22222222-2222-2222-2222-222222222222', 'cccccccc-0000-0000-0000-000000000002');
    raise exception 'overlapping job was accepted';
  exception when exclusion_violation then null; end;
end $$;

-- alternatives exclude the requested start and come closest-first ------------------------------
do $$ begin
  assert (select count(*) from alternative_slots('bbbbbbbb-0000-0000-0000-000000000002')) between 1 and 6, 'alternatives returned';
  assert not exists (select 1 from alternative_slots('bbbbbbbb-0000-0000-0000-000000000002') where starts_at = pg_temp.sd('10:30')), 'requested start excluded';
  assert (select starts_at from alternative_slots('bbbbbbbb-0000-0000-0000-000000000002') limit 1) in (pg_temp.sd('10:00'), pg_temp.sd('11:00')), 'closest first';
end $$;

-- client cancels → request reopens ------------------------------------------------------------------
update jobs set status = 'cancelado', cancelled_by = 'cliente' where id = 'dddddddd-0000-0000-0000-000000000001';
do $$ begin
  assert (select status from requests where id = 'bbbbbbbb-0000-0000-0000-000000000001') = 'abierta', 'request reopened after cancel';
  assert (select free_pros from available_starts('21053102-d6ed-428c-a567-1f73eac07130', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688', (select v from t where k = 'd1')::date) where starts_at = pg_temp.sd('10:00')) = 2, 'Bea free again';
end $$;

-- demand without offer: no address, no time, but zone + service (bot step 2.4) ----------------------------
insert into requests (client_id, service_id, zone_id, status, notify_when_open, source_ref) values
  ('aaaaaaaa-0000-0000-0000-000000000002', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688', '15051504-b1fb-4f7d-8717-997b4f4142d6', 'sin_oferta', true, 'ig');
do $$ begin
  assert (select count(*) from requests where status = 'sin_oferta' and notify_when_open) = 1, 'demand recorded';
  begin
    insert into requests (client_id, service_id, zone_id) values ('aaaaaaaa-0000-0000-0000-000000000002', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688', '15051504-b1fb-4f7d-8717-997b4f4142d6');
    raise exception 'open request without address/time was accepted';
  exception when check_violation then null; end;
end $$;

-- payout account for tips -------------------------------------------------------------------------------
insert into pro_payout_accounts (pro_id, bank, account_type, account_number, holder_name)
  values ('22222222-2222-2222-2222-222222222222', 'Banreservas', 'ahorros', '0000000000', 'Beatriz Pérez');

select 'smoke 0020/0021: all assertions passed' as result;
rollback;
