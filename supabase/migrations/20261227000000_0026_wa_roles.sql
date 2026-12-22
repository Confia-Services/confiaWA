-- 0026 · one WhatsApp number for both audiences: which bot each phone talks to
--
-- Decision 22 dec 2026: launch and tests run on a single number. The webhook used to tell the two bots apart by the
-- phone_number_id a message arrived on; with one number it asks the sender once ("¿Eres profesional o quieres un
-- servicio?") and remembers the answer here. A phone that is both (a pro who also books) switches with
-- "modo cliente" / "modo profesional". With two numbers the app ignores this table.

create table wa_roles (
  wa_id text primary key,                                   -- WhatsApp id as Meta sends it (digits, no +)
  role text not null check (role in ('pro', 'cliente')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table wa_roles is 'Single-number mode: which bot (pro / cliente) a WhatsApp number currently talks to.';

alter table wa_roles enable row level security;               -- service role only, like bot_sessions
grant select, insert, update, delete on wa_roles to service_role;
