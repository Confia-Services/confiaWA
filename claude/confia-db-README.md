# Confía · base de datos v0

Schema Supabase del data map v2.1 (`claude/confia-data-map-v2.md`) más la especificación del cliente (`claude/confia-cliente-spec-v1.md`, 0020–0021). 31 tablas, 8 vistas. **Aplicado en `confia-prod` el 26 oct 2026 (0001–0018 + seed).** Los archivos 0001–0010 se perdieron y en prod solo quedaron registradas 0011–0018; el 13 nov 2026 se regeneró `0000_baseline.sql` desde el catálogo de prod, de modo que `0000 + 0011–0018 + seed` reconstruye la base completa (verificado con `supabase/tests/run_local.sh`: huella de catálogo idéntica a prod).

## Estructura

```
supabase/
  migrations/
    0000_baseline.sql           esquema completo previo a 0011, regenerado desde confia-prod (13 nov 2026).
                                Sustituye a 0001–0010 (extensiones y enums · config · personas · verificación ·
                                franjas · transacciones · mensajería · vistas y funciones · RLS · crons), cuyos archivos se perdieron.
    0011_services_v1.sql        lista definitiva de servicios (26 oct)
    0012_channels.sql           multicanal: client_identities · requests.channel · channel_events · bot_sessions por (channel, line, external_id)
    0013_client_confirm_quality.sql  veto del cliente (tarjeta) · pedir por nombre · calidad: qc_due · cron_quality_suspend
    0014_addresses_dispatch_timing.sql  etiqueta de dirección ("Casa") · tiempos de despacho mismo día / otro día · alternative_slots()
    0015_enable_pg_cron.sql     activa pg_cron y programa los 6 crons (solo Supabase)
    0016_security_hardening.sql vistas security_invoker · anon sin acceso a nada · search_path fijo
    0017_revoke_public_execute.sql  funciones solo para service_role (+ is_staff para authenticated)
    0018_storage_buckets.sql    buckets kyc · pgr · job-photos (privados) · portfolio (público), 10 MB, solo imágenes/PDF
    0019_pro_categories_rate_specialty.sql  precio y especialidad por categoría que captura el bot de registro (provisional, §6b)
    0020_exact_time_catalog.sql hora exacta (requests.requested_at) · bloques de disponibilidad · sin cola ni veto · slug y nombre público de la pro ·
                                consentimiento del cliente · cuenta de la pro para propinas · zonas con ciudad · available_starts / catalog_pros (21 dic 2026)
    0021_client_bot.sql         lo que usa el bot del cliente: requests.zone_id · demanda sin oferta (sin dirección ni hora) · notify_when_open ·
                                identidad WhatsApp sin "+" · offer_pros / bookable_days / menu_categories · consent_version y terms_url (22 dic 2026)
    0022_dispatch.sql           despacho desde código: dispatch_pending / dispatch_next_offer / pro_offer_reply / job_card · ofertas por hora (slot_at) ·
                                un job vivo por request · set/clear_availability · cancel_job_by_client · cron_dispatch_tick (pg_net + Vault) (22 dic 2026)
    0023_relay_close.sql        relay y cierre: job_card(job | client | pro, closed) con fotos, garantía y quién calificó · pro_mark_ready · pro_delay_job ·
                                open_dispute · msg_type con video/document/sticker/contacts · transiciones de job sin en_cola (22 dic 2026)
    0024_catalog_pages.sql      páginas públicas: ratings.comment_status (reseñas aprobadas) · catalog_next_starts · catalog_profile · catalog_zones ·
                                catalog_services · dispatch_pending con service_slug (22 dic 2026)
    0025_known_client_reminders.sql
- `20261227000000_0026_wa_roles.sql` — un solo número de WhatsApp para pros y clientas: `wa_roles(wa_id, role)` guarda a qué bot habla cada teléfono (pregunta de rol al primer mensaje; cambio con *modo cliente* / *modo profesional*). Con dos números la app la ignora. (22 dic 2026)
                                clienta conocida y recordatorios: client_last_order · jobs.on_way_at / arrived_at + pro_job_progress ·
                                jobs.reminder_sent_at / rating_reminder_sent_at · reminder_due_at · reminders_due · reminder_mark_sent ·
                                job_card con las marcas · setting cita_reminder_hours (22 dic 2026)
  seed.sql                      zonas, categorías, servicios definitivos (26 oct), settings
  tests/
    run_local.sh                reconstruye todo en un Postgres local (0000 → 0011–0018 → seed) y imprime la huella del catálogo
    _supabase_stub.sql          roles, auth.uid(), storage.buckets… lo mínimo de la plataforma para correr sin Supabase
    schema_catalog.sql          snapshot del catálogo como texto; corre igual en prod y en local para compararlos
    smoke.sql                   tres pros ficticias verificadas: rejilla de horas, catálogo, despacho (ofertas, sí/no, carrera, re-hora, disponibilidad,
                                cancelación de la clienta), solape, relay y cierre (mensajes, voy tarde, fotos, listo, rating, propina, disputa,
                                garantía vencida), páginas públicas (perfil, reseñas aprobadas, próximas horas), última orden de la clienta,
                                en camino / llegué, recordatorios, demanda sin oferta, identidades (0020–0025). Se revierte al final.
                                (el smoke original onboarding → cierre → disputa se perdió con 0001–0010; pendiente de rehacer)
```

## Aplicar en Supabase

Ya está aplicado en `confia-prod` (ref `mymhxetdaabalragmyso`). Para migraciones nuevas:

```bash
supabase link --project-ref mymhxetdaabalragmyso
supabase db push          # aplica solo las migrations/ que falten
```

La tabla `supabase_migrations.schema_migrations` lleva el registro; no re-aplicar a mano.

`0000_baseline.sql` ya está aplicada en prod (es el esquema que dejaron 0001–0010) y **registrada** en `schema_migrations` el 21 dic 2026, igual que `0019` (que se había aplicado a mano). `db push` ya no intentará re-aplicarlas. Si alguna vez hiciera falta repetir el registro:

```bash
supabase migration repair --status applied 0000
supabase migration repair --status applied 20261126000000
```

## Probar en local

Requiere Postgres 16+ con `pg_cron` instalado y precargado (`shared_preload_libraries='pg_cron'`, `cron.database_name='confia_test'`) y una conexión superusuario por variables `PG*`:

```bash
DBNAME=confia_test supabase/tests/run_local.sh
```

Al final imprime un md5 por clase de objeto (tablas, constraints, funciones, vistas, policies, crons…). Para comparar con prod, ejecuta `supabase/tests/schema_catalog.sql` en el SQL editor de Supabase cambiando la última línea por `select k, md5(coalesce(v,'')), length(coalesce(v,'')) from cat order by k`. Todo debe coincidir salvo `default_acl_postgres_public` si el local no es Postgres 17 (el privilegio `m` de MAINTAIN no existe en 16).

Buckets ya creados (0018). Falta solo: crear el primer usuario staff en Auth y hacer `insert into staff`.

## Reglas que la base de datos hace cumplir sola

| Regla | Dónde |
|---|---|
| `pros.status = 'verificada'` solo con KYC + PGR vigente + 2 referencias + N fotos + 1 categoría | `trg_pro_status_gate` |
| Un job nace solo de una `dispatch_offer` con `response = 'si'`; hora y duración salen de la solicitud y el servicio (0020: el cliente ya eligió o delegó antes de pedir, no hay veto) | `trg_job_insert`, `trg_job_times` |
| Una pro no puede tener dos citas que se solapen en el tiempo, ni dos bloques de disponibilidad solapados | `jobs_no_overlap`, `availability_blocks_no_overlap` (exclusion, btree_gist) |
| La clienta solo ve horas con alguna pro verificada, inscrita en el servicio, con bloque que cubre la duración y sin cita encima | `available_starts()` |
| Al verificarse, la pro recibe `slug` único para su perfil público; el nombre público es "Ana R." | `trg_pro_slug`, `pro_public_name()` |
| Promedio de las últimas 5 calificaciones < 4.2 → pro `suspendida` | `cron_quality_suspend` |
| `listo` exige ≥1 foto; cliente califica → cerrado; garantía = cierre + 7 días | `trg_job_status`, `trg_rating_closes` |
| Disputa solo dentro de garantía | `trg_job_status` |
| Teléfonos y pedidos de llamada bloqueados en el relay | `relay_block_reason()` |
| Pro solo ofrece servicios de categorías en las que está inscrita | `check_pro_service_category` |
| Foto con rostro ⇒ consentimiento | check en `portfolio_items` |
| Todo cambio de verificación y de job queda en `*_events` | triggers |
| 30 días tras baja se borran cédula, KYC, PGR, referencias, redes | `cron_purge_deleted_pros` |

## Lo que los scripts llaman

Los scripts (Supabase Edge Functions, `functions/`) son pegamento entre el webhook de WhatsApp y estas funciones/vistas. No guardan estado ni reglas de negocio: si falta una regla, es migración.

- `available_starts(zone_id, service_id, date[, pro_id])` → horas pedibles con nº de pros libres; alimenta la rejilla del bot y el catálogo.
- `catalog_enabled(zone_id, service_id)` → si hay ≥ `catalog_min_pros` para ofrecer "Ver profesionales".
- `catalog_pros(zone_id, service_id, date)` → tarjetas del catálogo ordenadas (disponibles primero, nuevas intercaladas 1 de 3, rating, respuesta). Sin foto de rostro.
- `menu_categories()` → categorías que ve la clienta: activas, sin legal_hold y con alguna pro verificada en una zona activa.
- `offer_pros(zone_id, service_id)` → cuántas pros verificadas ofrecen el servicio en la zona; 0 = la solicitud se guarda como `sin_oferta` (demanda medida).
- `bookable_days(zone_id, service_id, desde, días, pro_id?)` → qué días próximos tienen alguna hora libre, en una sola llamada.
- `dispatch_candidates(request_id)` → lista ordenada (preferida primero, misma rotación de nuevas) de pros verificadas, con bloque libre, sin solape, no preguntadas para esa hora y sin otra oferta pendiente.
- `dispatch_pending([request_id])` → solicitudes abiertas con hora: todo lo que el despachador necesita (clienta, servicio, precio, zona, dirección, preferida, marcas de tiempo, ofertas enviadas, oferta pendiente).
- `catalog_next_starts(zone_id, service_id, pro_id, desde, días)` → la primera hora pedible de cada día próximo con disponibilidad ("Disponible hoy 3:00 pm · mañana 10:00 am").
- `catalog_profile(slug)` → el perfil público en una fila: nombre público, sello, rating, zona, servicios con precio de tabla, portafolio aprobado, reseñas aprobadas (sin nombre de clienta), bloques de la semana. Nunca teléfono, cédula, nombre legal ni foto de rostro.
- `catalog_zones()` / `catalog_services()` → lo que ofrece `/pros` sin parámetros.
- `client_last_order(client_id)` → su última cita cerrada: servicio, sector, dirección y la pro solo si la calificó con 4–5 y sigue verificada ("Lo mismo de antes").
- `pro_job_progress(job_id, 'en_camino' | 'llego')` → marca `on_way_at` / `arrived_at` en la cita abierta; `ok` / `already` / `not_open`.
- `reminders_due()` → lo que toca mandar ahora: `cita` (2 h antes, nunca antes de las 7:30 → la víspera a las 7:30 pm; no si se reservó después de esa hora) y `rating` (12 h tras `listo` sin calificación, dentro de la ventana de cierre). `reminder_mark_sent(job_id, kind)` lo marca; `reminder_due_at(ts)` es la regla.
- `dispatch_next_offer(request_id)` → bloquea la solicitud, la pasa a `despachando` e inserta la siguiente oferta (o nada si está pausada, hay una pendiente o no quedan candidatas). Las ofertas llevan `slot_at`: al cambiar la hora se puede volver a preguntar a las mismas pros.
- `pro_offer_reply(pro_id, texto)` → resuelve la oferta pendiente de la pro: `none` · `invalida` · `no` · `job` (crea el job) · `overlap` (carrera: ya se le ocupó) · `request_closed`.
- `job_card(job_id | null, client_id | null, pro_id | null, closed)` → la tarjeta de la cita: pro (nombre, foto, rating, trabajos), servicio, hora, dirección, clienta, fotos, fechas de cierre, garantía y quién calificó. Por clienta: su cita abierta; por pro: la suya (activa primero); con `closed`: la cita más reciente de la clienta esperando rating o cerrada dentro de la garantía (`cuenta`, `problema`).
- `pro_mark_ready(job_id)` → `listo`: `ok` (→ `esperando_cliente`) · `no_photos` · `not_open`.
- `pro_delay_job(job_id, hora)` → `voy tarde`: `ok` · `overlap` · `not_open`.
- `open_dispute(job_id, quién, motivo)` → `ok` (job → `en_disputa`) · `expired` · `already` · `not_closed`.
- `set_availability(pro_id, desde, hasta[, fuente])` / `clear_availability(pro_id, día)` → bloques de la pro desde el chat, fusionando solapes.
- `cancel_job_by_client(job_id)` → cancela por la clienta, marca si fue tardía (`late_cancel_hours`) y cierra la solicitud.
- `cron_dispatch_tick()` → cada minuto (pg_cron) llama con pg_net a la URL guardada en Vault (`dispatch_tick_url`, `dispatch_secret`); sin secretos no hace nada.
- `answer_offer(offer_id, texto)` → parsea sí/no/variantes de la pro; devuelve `si` · `no` · `invalida` (lo usa `pro_offer_reply`).
- `pro_card` (vista) → lo que va en la tarjeta al cliente: foto, sello, rating, 3 fotos.
- `answer_offer_client(offer_id, texto)` → `si` · `otra` · null (re-preguntar). Con `otra`, el script sigue el despacho y avisa a la pro "no se concretó".
- `requests.preferred_pro_id` → pedir por nombre; `dispatch_candidates` la pone primera si cumple.
- `qc_due` (vista) → trabajos cerrados de pros nuevas pendientes de llamada de QC.
- `request_is_sameday(request_id)` y `settings.dispatch_*` → qué tiempos aplicar en la espera.
- `alternative_slots(request_id)` → hasta 6 horas de los próximos 3 días con alguna pro libre, las más cercanas a la pedida primero.
- `resolve_job_for_message(channel, line, external_id)` → a qué job va un mensaje entrante y si debe bloquearse.
- `relay_block_reason(texto)` → `telefono` · `llamada` · null.
- `verification_checklist` → qué le falta a la pro (mensaje de checklist).
- `bot_sessions` → estado del paso actual por (canal, línea, identidad).

## Provisional / abierto (igual que en CLAUDE.md §10)

- `services.reference_price`: provisional hasta §6b (inclinación: banda ±20% sobre la referencia).
- `pro_services.price`, `jobs.agreed_price`: null hasta §6b.
- `settings.portfolio_min` (3) y `pgr_max_age_days` (90, columna generada en `background_checks`): propuestos.
- Retención de `messages` (180 días): para el abogado.
- Sin campo de alergias a propósito (Art. 6).
- Canales: solo `whatsapp` activo en v0. `instagram` y `app` existen en el enum para no migrar después; se encienden por decisión escrita en CLAUDE.md.
