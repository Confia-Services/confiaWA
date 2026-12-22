-- Smoke test for the booking model (0020–0026): three fictitious verified pros, availability blocks, bookable starts,
-- catalog order, dispatch (offers, sí/no, races, client cancellation), overlap protection, relay and closing, demand without
-- offer, WhatsApp identities, known client, pro progress and reminders. Runs inside a transaction and rolls back, so the catalog fingerprint printed by
-- run_local.sh is unaffected.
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

-- dispatch functions (0022) -------------------------------------------------------------------------------
-- request 1 is open again at 10:00 with Bea already asked; request 2 (Laura, 10:30) is open with Bea asked too.
do $$
declare o record; rp record;
begin
  assert (select count(*) from dispatch_pending()) = 2, 'two open requests with a time';
  assert (select client_wa from dispatch_pending('bbbbbbbb-0000-0000-0000-000000000001')) = '18090000301', 'pending row carries the client wa_id';
  assert (select offers_sent from dispatch_pending('bbbbbbbb-0000-0000-0000-000000000001')) = 1, 'one offer already sent';

  select * into o from dispatch_next_offer('bbbbbbbb-0000-0000-0000-000000000001');
  assert o.pro_id = '11111111-1111-1111-1111-111111111111', 'next offer goes to Ana (Bea was already asked)';
  assert o.rank = 2, 'second offer for this request';
  assert o.pro_phone = '+18090000101', 'offer row carries her phone';
  assert (select status from requests where id = 'bbbbbbbb-0000-0000-0000-000000000001') = 'despachando', 'request now despachando';
  assert (select dispatch_started_at from requests where id = 'bbbbbbbb-0000-0000-0000-000000000001') is not null, 'dispatch start stamped';
  assert (select offer_pending from dispatch_pending('bbbbbbbb-0000-0000-0000-000000000001')), 'offer pending';
  assert not exists (select 1 from dispatch_next_offer('bbbbbbbb-0000-0000-0000-000000000001')), 'no second offer while one is pending';
  assert (select count(*) from dispatch_candidates('bbbbbbbb-0000-0000-0000-000000000002')) = 0, 'a pro with a pending offer is skipped for other requests';

  select * into rp from pro_offer_reply('11111111-1111-1111-1111-111111111111', 'a qué hora es?');
  assert rp.outcome = 'invalida', 'free text is bounced';
  assert (select response from dispatch_offers where id = o.offer_id) is null, 'offer still pending after invalid text';
  select * into rp from pro_offer_reply('33333333-3333-3333-3333-333333333333', 'si');
  assert rp.outcome = 'none', 'pro without pending offer → none';

  select * into rp from pro_offer_reply('11111111-1111-1111-1111-111111111111', 'Voy');
  assert rp.outcome = 'job' and rp.job_id is not null, 'sí creates the job';
  assert (select status from requests where id = 'bbbbbbbb-0000-0000-0000-000000000001') = 'asignada', 'request assigned by the trigger';
  assert (select pro_name from job_card(rp.job_id)) = 'Ana Rodríguez', 'job card by job';
  assert (select job_id from job_card(null, 'aaaaaaaa-0000-0000-0000-000000000001')) = rp.job_id, 'job card by client';
  assert (select scheduled_at from job_card(rp.job_id)) = pg_temp.sd('10:00'), 'card shows the start';
  assert (select count(*) from dispatch_pending()) = 1, 'only Laura''s request is still open';
  assert not exists (select 1 from dispatch_next_offer('bbbbbbbb-0000-0000-0000-000000000002')), 'nobody left for 10:30 (Ana busy, Bea asked)';
end $$;

-- race: Ana says sí to a 10:30 offer while she already holds 10:00–11:00 ---------------------------------------
insert into dispatch_offers (id, request_id, pro_id, rank, expires_at) values
  ('cccccccc-0000-0000-0000-000000000003', 'bbbbbbbb-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 2, now() + interval '5 min');
do $$
declare rp record;
begin
  select * into rp from pro_offer_reply('11111111-1111-1111-1111-111111111111', 'ok');
  assert rp.outcome = 'overlap', 'sí on an overlapping slot is reported, not raised';
  assert (select response from dispatch_offers where id = 'cccccccc-0000-0000-0000-000000000003') = 'si', 'her answer is kept';
  assert (select status from requests where id = 'bbbbbbbb-0000-0000-0000-000000000002') in ('abierta', 'despachando'), 'request still open';
end $$;

-- request closed before the pro answers ------------------------------------------------------------------------
insert into dispatch_offers (id, request_id, pro_id, rank, expires_at) values
  ('cccccccc-0000-0000-0000-000000000004', 'bbbbbbbb-0000-0000-0000-000000000002', '33333333-3333-3333-3333-333333333333', 3, now() + interval '5 min');
update requests set status = 'cancelada' where id = 'bbbbbbbb-0000-0000-0000-000000000002';
do $$
declare rp record;
begin
  select * into rp from pro_offer_reply('33333333-3333-3333-3333-333333333333', 'dale');
  assert rp.outcome = 'request_closed', 'sí on a cancelled request → request_closed';
end $$;

-- no → next; availability declared from the chat ----------------------------------------------------------------
insert into requests (id, client_id, service_id, zone_id, address_id, requested_at) values
  ('bbbbbbbb-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000002', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688',
   '21053102-d6ed-428c-a567-1f73eac07130', 'aaaaaaaa-0000-0000-0000-000000000012', pg_temp.sd('14:00'));
do $$
declare o record; rp record; b availability_blocks%rowtype;
begin
  select * into o from dispatch_next_offer('bbbbbbbb-0000-0000-0000-000000000003');
  assert o.pro_id = '22222222-2222-2222-2222-222222222222', 'at 14:00 only Bea has a block';
  select * into rp from pro_offer_reply('22222222-2222-2222-2222-222222222222', 'no puedo');
  assert rp.outcome = 'no', 'no is recorded';
  assert not exists (select 1 from dispatch_next_offer('bbbbbbbb-0000-0000-0000-000000000003')), 'nobody else at 14:00';

  -- the client moves to 15:00: Bea (asked for 14:00) can be asked again
  update requests set requested_at = pg_temp.sd('15:00'), status = 'abierta', dispatch_started_at = null where id = 'bbbbbbbb-0000-0000-0000-000000000003';
  select * into o from dispatch_next_offer('bbbbbbbb-0000-0000-0000-000000000003');
  assert o.pro_id = '22222222-2222-2222-2222-222222222222' and o.rank = 1, 'after a reschedule the same pro is asked again, rank restarts';
  assert (select offers_sent from dispatch_pending('bbbbbbbb-0000-0000-0000-000000000003')) = 1, 'offers_sent counts the current start only';
  perform pro_offer_reply('22222222-2222-2222-2222-222222222222', 'no');
  update requests set requested_at = pg_temp.sd('14:00') where id = 'bbbbbbbb-0000-0000-0000-000000000003';

  b := set_availability('33333333-3333-3333-3333-333333333333', pg_temp.sd('14:00'), pg_temp.sd('16:00'));
  b := set_availability('33333333-3333-3333-3333-333333333333', pg_temp.sd('15:00'), pg_temp.sd('18:00'));
  assert (select count(*) from availability_blocks where pro_id = '33333333-3333-3333-3333-333333333333') = 1, 'overlapping blocks merge';
  assert b.starts_at = pg_temp.sd('14:00') and b.ends_at = pg_temp.sd('18:00'), 'merged block spans 14–18';

  select * into o from dispatch_next_offer('bbbbbbbb-0000-0000-0000-000000000003');
  assert o.pro_id = '33333333-3333-3333-3333-333333333333', 'Carla becomes the candidate once she declares the block';
  assert clear_availability('33333333-3333-3333-3333-333333333333', (select v from t where k = 'd1')::date) = 1, 'day cleared';
end $$;

-- client cancels her confirmed appointment (§2.11) ---------------------------------------------------------------
do $$
declare c record; j uuid;
begin
  select job_id into j from job_card(null, 'aaaaaaaa-0000-0000-0000-000000000001');
  select * into c from cancel_job_by_client(j);
  assert c.late = false, 'tomorrow is not a late cancellation';
  assert c.pro_phone = '+18090000101', 'pro to notify';
  assert (select status from jobs where id = j) = 'cancelado', 'job cancelled';
  assert (select status from requests where id = 'bbbbbbbb-0000-0000-0000-000000000001') = 'cancelada', 'request closed, not reopened';
  assert (select actor from job_events where job_id = j and to_status = 'cancelado') = 'cliente', 'event attributed to the client';
  assert not exists (select 1 from cancel_job_by_client(j)), 'second cancel is a no-op';
end $$;

-- late cancellation: an appointment one hour from now ----------------------------------------------------------------
insert into requests (id, client_id, service_id, zone_id, address_id, requested_at) values
  ('bbbbbbbb-0000-0000-0000-000000000004', 'aaaaaaaa-0000-0000-0000-000000000002', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688',
   '21053102-d6ed-428c-a567-1f73eac07130', 'aaaaaaaa-0000-0000-0000-000000000012', now() + interval '1 hour');
insert into dispatch_offers (id, request_id, pro_id, rank, expires_at, response, responded_at) values
  ('cccccccc-0000-0000-0000-000000000005', 'bbbbbbbb-0000-0000-0000-000000000004', '22222222-2222-2222-2222-222222222222', 1, now() + interval '5 min', 'si', now());
insert into jobs (id, request_id, pro_id, offer_id) values
  ('dddddddd-0000-0000-0000-000000000004', 'bbbbbbbb-0000-0000-0000-000000000004', '22222222-2222-2222-2222-222222222222', 'cccccccc-0000-0000-0000-000000000005');
do $$
declare c record;
begin
  select * into c from cancel_job_by_client('dddddddd-0000-0000-0000-000000000004');
  assert c.late, 'one hour ahead is late';
  assert (select note from job_events where job_id = 'dddddddd-0000-0000-0000-000000000004' and to_status = 'cancelado') = 'cancelación tardía', 'late note recorded';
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

-- relay and closing (0023, §2.10–2.12): Bea's appointment with the second client ------------------------------
insert into requests (id, client_id, service_id, zone_id, address_id, requested_at) values
  ('bbbbbbbb-0000-0000-0000-000000000005', 'aaaaaaaa-0000-0000-0000-000000000002', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688',
   '21053102-d6ed-428c-a567-1f73eac07130', 'aaaaaaaa-0000-0000-0000-000000000012', pg_temp.sd('16:00'));
insert into dispatch_offers (id, request_id, pro_id, rank, expires_at, response, responded_at) values
  ('cccccccc-0000-0000-0000-000000000006', 'bbbbbbbb-0000-0000-0000-000000000005', '22222222-2222-2222-2222-222222222222', 1, now() + interval '5 min', 'si', now());
insert into jobs (id, request_id, pro_id, offer_id) values
  ('dddddddd-0000-0000-0000-000000000005', 'bbbbbbbb-0000-0000-0000-000000000005', '22222222-2222-2222-2222-222222222222', 'cccccccc-0000-0000-0000-000000000006');
do $$
declare c record; j uuid := 'dddddddd-0000-0000-0000-000000000005';
begin
  select * into c from job_card(null, null, '22222222-2222-2222-2222-222222222222');
  assert c.job_id = j and c.photos = 0 and not c.rated_by_client, 'card by pro: her open job';
  assert (select job_id from job_card(null, 'aaaaaaaa-0000-0000-0000-000000000002')) = j, 'card by client: the open job';
  assert not exists (select 1 from job_card(null, 'aaaaaaaa-0000-0000-0000-000000000002', null, true)), 'nothing closed yet';

  -- relay: the first exchanged message activates the job
  insert into messages (job_id, direction, type, body) values (j, 'cliente_a_pro', 'text', 'Ya estoy en casa, el portero te abre');
  assert (select status from jobs where id = j) = 'activo', 'first relayed message → activo';
  assert relay_block_reason('llámame al 809-555-1234') = 'telefono', 'phone number blocked';
  assert relay_block_reason('mejor llámame') = 'llamada', 'call request blocked';
  assert relay_block_reason('subo en 5 min') is null, 'logistics pass';

  -- voy tarde
  assert pro_delay_job(j, pg_temp.sd('16:30')) = 'ok', 'delay accepted';
  assert (select scheduled_at from jobs where id = j) = pg_temp.sd('16:30'), 'start moved';
  assert (select ends_at from jobs where id = j) = pg_temp.sd('17:30'), 'end follows the start';

  -- listo needs a photo
  assert pro_mark_ready(j) = 'no_photos', 'listo without photos is refused';
  insert into job_photos (job_id, url) values (j, 'job-photos/' || j || '/1.jpg');
  assert pro_mark_ready(j) = 'ok', 'listo with a photo';
  assert (select status from jobs where id = j) = 'esperando_cliente', 'waiting for the client';
  assert pro_mark_ready(j) = 'not_open', 'second listo is a no-op';
  assert (select photos from job_card(j)) = 1, 'card counts the photo';
  assert (select job_id from job_card(null, 'aaaaaaaa-0000-0000-0000-000000000002', null, true)) = j, 'closed-scope card finds the job awaiting rating';
  assert pro_delay_job(j, pg_temp.sd('17:00')) = 'not_open', 'no delay after listo';

  -- problema before the rating: not closed yet
  assert open_dispute(j, 'cliente', 'x') = 'not_closed', 'no dispute while waiting for the rating';

  -- the client rates → closed with guarantee
  insert into ratings (job_id, direction, score, comment) values (j, 'cliente_a_pro', 5, null);
  assert (select status from jobs where id = j) = 'cerrado', 'rating closes the job';
  assert (select guarantee_until from jobs where id = j) = (now() + interval '7 days')::date, '7-day guarantee';
  assert (select rated_by_client and not rated_by_pro from job_card(j)), 'card knows who rated';
  update ratings set comment = 'Excelente, muy puntual' where job_id = j and direction = 'cliente_a_pro';
  insert into ratings (job_id, direction, score) values (j, 'pro_a_cliente', 5);
  insert into payment_records (job_id, status) values (j, 'pago');
  insert into tips (job_id, amount) values (j, 200);
  assert (select rated_by_pro from job_card(j)), 'pro rated the client';
  assert (select job_id from job_card(null, 'aaaaaaaa-0000-0000-0000-000000000002', null, true)) = j, 'closed job still under guarantee is found for cuenta/problema';
  assert not exists (select 1 from job_card(null, null, '22222222-2222-2222-2222-222222222222')), 'the pro is free again';

  -- problema inside the guarantee
  assert open_dispute(j, 'cliente', 'La uña se levantó al día siguiente') = 'ok', 'dispute opened';
  assert (select status from jobs where id = j) = 'en_disputa', 'job in dispute';
  assert open_dispute(j, 'cliente', 'otra vez') = 'already', 'one open dispute per job';
  update disputes set status = 'resuelta_cliente' where job_id = j;
  assert (select status from jobs where id = j) = 'cerrado', 'resolving the dispute closes the job again';

  -- guarantee expired
  update jobs set guarantee_until = current_date - 1 where id = j;
  assert open_dispute(j, 'cliente', 'tarde') = 'expired', 'no dispute after the guarantee';
  assert not exists (select 1 from job_card(null, 'aaaaaaaa-0000-0000-0000-000000000002', null, true)), 'expired job is out of the closed scope';
end $$;

-- known client, en camino / llegué, reminders (0025, hito 7) ----------------------------------------------
do $$
declare lo record; j uuid := 'dddddddd-0000-0000-0000-000000000005'; j4 uuid := 'dddddddd-0000-0000-0000-000000000008';
begin
  -- an open appointment for the progress and reminder checks: María with Ana, tomorrow 14:00
  insert into requests (id, client_id, service_id, zone_id, address_id, requested_at) values
    ('bbbbbbbb-0000-0000-0000-000000000008', 'aaaaaaaa-0000-0000-0000-000000000001', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688',
     '21053102-d6ed-428c-a567-1f73eac07130', 'aaaaaaaa-0000-0000-0000-000000000011', pg_temp.sd('14:00'));
  insert into dispatch_offers (id, request_id, pro_id, rank, expires_at, response, responded_at) values
    ('cccccccc-0000-0000-0000-000000000009', 'bbbbbbbb-0000-0000-0000-000000000008', '11111111-1111-1111-1111-111111111111', 1, now() + interval '5 min', 'si', now());
  insert into jobs (id, request_id, pro_id, offer_id) values
    (j4, 'bbbbbbbb-0000-0000-0000-000000000008', '11111111-1111-1111-1111-111111111111', 'cccccccc-0000-0000-0000-000000000009');

  -- Laura's last order: Bea, rated 5 → repeatable with the pro
  update jobs set guarantee_until = current_date + 7 where id = j;
  select * into lo from client_last_order('aaaaaaaa-0000-0000-0000-000000000002');
  assert lo.job_id = j and lo.service_slug = 'manicure' and lo.zone_slug = 'naco' and lo.address_line = 'Calle 3 #4', 'last order: service, zone, address';
  assert lo.pro_id = '22222222-2222-2222-2222-222222222222' and lo.pro_name = 'Bea Pérez' and lo.pro_score = 5, 'last order keeps the pro rated 5';
  update ratings set score = 3 where job_id = j and direction = 'cliente_a_pro';
  select * into lo from client_last_order('aaaaaaaa-0000-0000-0000-000000000002');
  assert lo.pro_id is null and lo.service_id is not null, 'rated 3: same service, no pro';
  update ratings set score = 5 where job_id = j and direction = 'cliente_a_pro';
  update pros set status = 'suspendida' where id = '22222222-2222-2222-2222-222222222222';
  assert (select pro_id from client_last_order('aaaaaaaa-0000-0000-0000-000000000002')) is null, 'suspended pro is not repeated';
  update pros set status = 'verificada' where id = '22222222-2222-2222-2222-222222222222';
  assert not exists (select 1 from client_last_order('aaaaaaaa-0000-0000-0000-000000000001')), 'María never closed a job: nothing to repeat';

  -- en camino / llegué on María's open job (tomorrow 14:00, aceptado)
  assert pro_job_progress(j4, 'en_camino') = 'ok', 'en camino';
  assert pro_job_progress(j4, 'en_camino') = 'already', 'en camino twice';
  assert (select on_way_at is not null and arrived_at is null from jobs where id = j4), 'on_way_at only';
  assert pro_job_progress(j4, 'llego') = 'ok', 'llegué';
  assert (select arrived_at is not null from jobs where id = j4), 'arrived_at stamped';
  assert (select on_way_at is not null and arrived_at is not null from job_card(j4)), 'card carries both marks';
  assert pro_job_progress(j, 'llego') = 'not_open', 'closed job: not open';
  update jobs set on_way_at = null, arrived_at = null where id = j4;

  -- reminder timing: 2 h before, never before 07:30 → evening before 19:30
  assert reminder_due_at(pg_temp.sd('10:00')) = pg_temp.sd('08:00'), '10:00 → 08:00';
  assert reminder_due_at(pg_temp.sd('09:00')) = pg_temp.sd('19:30') - interval '1 day', '09:00 → evening before 19:30';
  assert reminder_due_at(pg_temp.sd('18:30')) = pg_temp.sd('16:30'), '18:30 → 16:30';

  -- reminders_due: the job tomorrow 14:00 is due only from 12:00 tomorrow (now is today): nothing yet
  assert not exists (select 1 from reminders_due() where kind = 'cita' and job_id = j4), 'not due yet';
  -- move the job to 1.5 h from now (created earlier): due
  update jobs set scheduled_at = now() + interval '90 min', created_at = now() - interval '1 day' where id = j4;
  assert exists (select 1 from reminders_due() where kind = 'cita' and job_id = j4 and pro_phone = '+18090000101' and client_name = 'María'), 'due: cita for both lines';
  perform reminder_mark_sent(j4, 'cita');
  assert not exists (select 1 from reminders_due() where kind = 'cita' and job_id = j4), 'sent once';
  -- booked after the reminder time → none
  update jobs set reminder_sent_at = null, created_at = now() where id = j4;
  assert not exists (select 1 from reminders_due() where kind = 'cita' and job_id = j4), 'late booking: no reminder';
  update jobs set scheduled_at = pg_temp.sd('14:00'), created_at = now() - interval '1 hour' where id = j4;

  -- rating nudge: a job waiting 13 h for the client, not rated
  insert into requests (id, client_id, service_id, zone_id, address_id, requested_at) values
    ('bbbbbbbb-0000-0000-0000-000000000007', 'aaaaaaaa-0000-0000-0000-000000000001', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688',
     '21053102-d6ed-428c-a567-1f73eac07130', 'aaaaaaaa-0000-0000-0000-000000000011', now() - interval '15 hours');
  insert into dispatch_offers (id, request_id, pro_id, rank, expires_at, response, responded_at) values
    ('cccccccc-0000-0000-0000-000000000008', 'bbbbbbbb-0000-0000-0000-000000000007', '11111111-1111-1111-1111-111111111111', 1, now(), 'si', now());
  insert into jobs (id, request_id, pro_id, offer_id, scheduled_at) values
    ('dddddddd-0000-0000-0000-000000000007', 'bbbbbbbb-0000-0000-0000-000000000007', '11111111-1111-1111-1111-111111111111', 'cccccccc-0000-0000-0000-000000000008', now() - interval '15 hours');
  insert into job_photos (job_id, url) values ('dddddddd-0000-0000-0000-000000000007', 'job-photos/x/1.jpg');
  update jobs set status = 'activo' where id = 'dddddddd-0000-0000-0000-000000000007';
  update jobs set status = 'esperando_cliente' where id = 'dddddddd-0000-0000-0000-000000000007';
  update jobs set completed_at = now() - interval '11 hours' where id = 'dddddddd-0000-0000-0000-000000000007';
  assert not exists (select 1 from reminders_due() where kind = 'rating'), '11 h: not yet';
  update jobs set completed_at = now() - interval '13 hours' where id = 'dddddddd-0000-0000-0000-000000000007';
  assert (select count(*) from reminders_due() where kind = 'rating' and job_id = 'dddddddd-0000-0000-0000-000000000007' and pro_name = 'Ana Rodríguez') = 1, '13 h: rating nudge due';
  perform reminder_mark_sent('dddddddd-0000-0000-0000-000000000007', 'rating');
  assert not exists (select 1 from reminders_due() where kind = 'rating'), 'nudge sent once';
  update jobs set rating_reminder_sent_at = null, completed_at = now() - interval '25 hours' where id = 'dddddddd-0000-0000-0000-000000000007';
  assert not exists (select 1 from reminders_due() where kind = 'rating'), 'past the auto-close window: nothing';
end $$;

-- catalog pages (0024, §3) ------------------------------------------------------------------------------
do $$
declare pr record; j uuid := 'dddddddd-0000-0000-0000-000000000005';
begin
  select * into pr from catalog_profile('ana-r');
  assert pr.public_name = 'Ana R.' and pr.zone_slug = 'naco' and pr.zone_city = 'Santo Domingo', 'profile basics';
  assert json_array_length(pr.portfolio) = 3, 'approved portfolio photos';
  assert pr.services->0->>'slug' = 'manicure' and (pr.services->0->>'price')::numeric = 700, 'services with the table price';
  assert json_array_length(pr.availability) >= 1, 'availability blocks of the week';
  assert not exists (select 1 from catalog_profile('nadie')), 'unknown slug → nothing';
  update pros set status = 'suspendida' where id = '33333333-3333-3333-3333-333333333333';
  assert not exists (select 1 from catalog_profile('carla-g')), 'suspended pro has no public profile';

  -- reviews appear only once approved
  assert json_array_length((select reviews from catalog_profile('bea-p'))) = 0, 'comment pending → no review';
  update ratings set comment_status = 'aprobada' where job_id = j and direction = 'cliente_a_pro';
  assert (select reviews->0->>'comment' from catalog_profile('bea-p')) = 'Excelente, muy puntual', 'approved comment is public';
  update ratings set comment = null where job_id = j and direction = 'cliente_a_pro';
  assert (select comment_status from ratings where job_id = j and direction = 'cliente_a_pro') = 'pendiente', 'no comment → nothing approved';

  -- next starts across days: Ana has 09–13 tomorrow
  assert (select count(*) from catalog_next_starts('21053102-d6ed-428c-a567-1f73eac07130', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688',
                                                   '11111111-1111-1111-1111-111111111111', current_date, 7)) = 1, 'one day with availability';
  assert (select min(starts_at) from catalog_next_starts('21053102-d6ed-428c-a567-1f73eac07130', 'e2adf9a8-43a4-4fd7-bfe0-c11006c4d688',
                                                         '11111111-1111-1111-1111-111111111111', current_date, 7)) = pg_temp.sd('09:00'), 'first start of the day';
  assert (select count(*) from catalog_zones() where slug = 'naco' and pros = 2) = 1, 'zones with verified pro count';
  assert exists (select 1 from catalog_services() where slug = 'manicure' and category_slug = 'unas'), 'services with category';
end $$;

-- shared number: remembered role per phone (0026) ------------------------------------------------------
do $$ begin
  insert into wa_roles (wa_id, role) values ('18090009999', 'cliente');
  insert into wa_roles (wa_id, role) values ('18090009999', 'pro') on conflict (wa_id) do update set role = excluded.role, updated_at = now();
  assert (select role from wa_roles where wa_id = '18090009999') = 'pro', 'role upsert switches the side';
  begin
    insert into wa_roles (wa_id, role) values ('18090009998', 'equipo');
    raise exception 'unexpected';
  exception when check_violation then null;
  end;
end $$;

select 'smoke 0020/0021/0022/0023/0024/0025/0026: all assertions passed' as result;
rollback;
