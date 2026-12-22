-- 0024 · catalog and profile pages (hito 6, spec claude/confia-cliente-spec-v1.md §3).
--   · ratings.comment_status: a client's comment is public only once the team approves it (spec §3: "reseñas aprobadas").
--   · catalog_next_starts(zone, service, pro, from, days): the first bookable start of each of the next days with
--     availability, for the card's "Disponible hoy 3:00 pm · mañana 10:00 am".
--   · catalog_profile(slug): everything the public profile page shows, as one row. Never phone, cédula, legal name,
--     social handles, face photo or pro→client ratings (spec §3).
--   · catalog_zones() / catalog_services(): what the /pros page offers when it opens without parameters.

alter table ratings add column comment_status review_status not null default 'pendiente';
create index ratings_public_comments_idx on ratings (job_id) where direction = 'cliente_a_pro' and comment_status = 'aprobada';

-- A rating without a comment has nothing to approve.
create or replace function trg_rating_comment_status() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.comment is null or btrim(new.comment) = '' then new.comment_status := 'pendiente'; end if;
  return new;
end $$;
create trigger ratings_comment_status before insert or update of comment on ratings for each row execute function trg_rating_comment_status();

-- ---------------------------------------------------------------------------------------------
-- next starts, across days
-- ---------------------------------------------------------------------------------------------
create or replace function catalog_next_starts(p_zone uuid, p_service uuid, p_pro uuid, p_from date, p_days int default 7)
returns table (starts_at timestamptz)
language sql stable set search_path = public as $$
  select (select min(s.starts_at) from available_starts(p_zone, p_service, d::date, p_pro) s)
  from generate_series(p_from, p_from + (p_days - 1), interval '1 day') d
  where exists (select 1 from available_starts(p_zone, p_service, d::date, p_pro))
  order by 1;
$$;

-- ---------------------------------------------------------------------------------------------
-- the public profile
-- ---------------------------------------------------------------------------------------------
create or replace function catalog_profile(p_slug text)
returns table (
  pro_id uuid, slug text, public_name text, verified_since date, certified boolean,
  avg_rating numeric, rating_count bigint, jobs_closed bigint,
  zone_id uuid, zone_slug text, zone_name text, zone_city text,
  services json, portfolio json, reviews json, availability json
)
language sql stable set search_path = public as $$
  select p.id, p.slug, pro_public_name(p.display_name), p.verified_at::date, p.infotep_verified_at is not null,
         st.avg_rating, st.rating_count, st.jobs_closed,
         z.id, z.slug, z.name, z.city,
         (select coalesce(json_agg(json_build_object(
                   'slug', s.slug, 'name', s.name, 'price', s.reference_price, 'duration_min', s.duration_min,
                   'category_slug', c.slug, 'category_name', c.name, 'category_color', c.color) order by c.name, s.name), '[]'::json)
            from pro_services ps
            join services s on s.id = ps.service_id and s.active
            join categories c on c.id = s.category_id and c.active and not c.legal_hold
           where ps.pro_id = p.id and ps.active),
         (select coalesce(json_agg(pi.url order by pi.created_at desc), '[]'::json)
            from portfolio_items pi where pi.pro_id = p.id and pi.status = 'aprobada'),
         (select coalesce(json_agg(json_build_object('score', r.score, 'comment', r.comment, 'month', to_char(r.created_at at time zone 'America/Santo_Domingo', 'YYYY-MM'))
                                   order by r.created_at desc), '[]'::json)
            from ratings r
            join jobs j on j.id = r.job_id and j.pro_id = p.id
           where r.direction = 'cliente_a_pro' and r.comment_status = 'aprobada'),
         (select coalesce(json_agg(json_build_object('starts_at', b.starts_at, 'ends_at', b.ends_at) order by b.starts_at), '[]'::json)
            from availability_blocks b
           where b.pro_id = p.id
             and b.ends_at > now()
             and b.starts_at < (current_date + 7)::timestamp at time zone 'America/Santo_Domingo')
  from pros p
  join pro_stats st on st.pro_id = p.id
  left join zones z on z.id = p.zone_id
  where p.slug = p_slug and p.status = 'verificada' and p.deleted_at is null;
$$;

-- ---------------------------------------------------------------------------------------------
-- what /pros offers without parameters
-- ---------------------------------------------------------------------------------------------
create or replace function catalog_zones()
returns table (id uuid, slug text, name text, city text, pros bigint)
language sql stable set search_path = public as $$
  select z.id, z.slug, z.name, z.city, count(p.id)
  from zones z
  left join pros p on p.zone_id = z.id and p.status = 'verificada' and p.deleted_at is null
  where z.active
  group by z.id
  order by z.city, z.name;
$$;

create or replace function catalog_services()
returns table (id uuid, slug text, name text, price numeric, duration_min smallint, category_slug text, category_name text, category_color text)
language sql stable set search_path = public as $$
  select s.id, s.slug, s.name, s.reference_price, s.duration_min, c.slug, c.name, c.color
  from services s
  join categories c on c.id = s.category_id
  where s.active and c.active and not c.legal_hold
  order by c.name, s.name;
$$;

-- ---------------------------------------------------------------------------------------------
-- dispatch_pending gains service_slug, so the bot can link the catalog by slug when the preferred pro says no
-- ---------------------------------------------------------------------------------------------
drop function dispatch_pending(uuid);
create or replace function dispatch_pending(p_request uuid default null)
returns table (
  request_id uuid, status request_status, created_at timestamptz,
  client_id uuid, client_wa text, client_name text,
  service_id uuid, service_slug text, service_name text, price numeric, duration_min int,
  zone_id uuid, zone_name text, zone_slug text, address_line text, notes text,
  requested_at timestamptz,
  preferred_pro_id uuid, preferred_pro_name text,
  dispatch_started_at timestamptz, update_sent_at timestamptz, alt_sent_at timestamptz, paused boolean,
  offers_sent int, offer_pending boolean
)
language sql stable set search_path = public as $$
  select r.id, r.status, r.created_at,
         c.id, ci.external_id, c.first_name,
         s.id, s.slug, s.name, s.reference_price, coalesce(s.duration_min, 60)::int,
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

grant execute on function
  catalog_next_starts(uuid, uuid, uuid, date, int), catalog_profile(text), catalog_zones(), catalog_services(), dispatch_pending(uuid)
to service_role;
