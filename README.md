# confiaWA

Confía Services · bot de WhatsApp (Next.js 15 + Supabase).

- `app/api/webhook/route.ts` — webhook de la Cloud API: verificación (GET), firma, deduplicación, y reparto por línea: registro de la pro (números) o bot del cliente (POST).
- `app/api/dispatch/tick/route.ts` — un paso de despacho por minuto (lo llama pg_cron desde Supabase con `Authorization: Bearer $DISPATCH_SECRET`).
- `lib/clientes/` — bot del cliente (spec §2.1–2.9, 2.11): `bot.ts` máquina de estados con botones y listas, `db.ts` acceso a Supabase detrás de una interfaz, `format.ts` fechas/horas/precios en español, `index.ts` cableado real.
- `lib/despacho/` — despacho (spec §4): `dispatcher.ts` ofertas una a una, temporizadores, alternativas, escalado y confirmación; `db.ts` las funciones SQL de 0022 detrás de una interfaz; `index.ts` cableado real.
- `lib/pros/` — lo que hace una pro registrada en su línea: responder sí/no a una oferta (`bot.ts` → despachador) y declarar disponibilidad en texto libre (`availability.ts`).
- `lib/whatsapp.ts` — envío de texto, botones y listas por línea (`pros` / `clientes`), normalización de mensajes entrantes y verificación de firma.
- `lib/supabase.ts` — sesiones (`bot_sessions`), menús desde `categories` / `zones`, eventos crudos (`channel_events`), alta de pros.
- `lib/env.ts` — variables de entorno con nombres canónicos y fallbacks.
- `tests/` — pruebas del cliente, del despacho y del bot de la pro con base de datos y WhatsApp falsos (`npm test`).
- `supabase/` — migraciones, seed y prueba local del esquema. Ver `claude/confia-db-README.md`.
- `claude/` — CLAUDE.md es la fuente de verdad del producto; `confia-cliente-spec-v1.md` es la especificación del área del cliente.

## Variables de entorno

Las de `.env.example`. Los nombres antiguos del primer despliegue siguen funcionando con aviso en el log; conviene renombrarlos en Vercel:

| Antiguo | Nuevo |
|---|---|
| `SUPABASE_SERVICE_KEY` | `SUPABASE_SERVICE_ROLE_KEY` |
| `WHATSAPP_PHONE_ID` | `WHATSAPP_PHONE_ID_PROS` |
| `WEBHOOK_VERIFY_TOKEN` | `WHATSAPP_VERIFY_TOKEN` |

`WHATSAPP_APP_SECRET` es nuevo: sin él, el webhook acepta cualquier POST y lo avisa en el log. Se saca de Meta for Developers → App → Configuración básica → App secret.

Opcionales: `CATALOG_BASE_URL` (sin ella el bot nunca ofrece "Ver profesionales"; la página llega en el hito 6) y `TEAM_ALERT_PHONE` (número que recibe por la línea de pros los avisos internos: pedido nuevo, cita confirmada, sin profesional, ayuda, cancelación tardía).

Despacho: `DISPATCH_SECRET` (obligatorio para que el tick funcione; cualquier cadena larga aleatoria, la misma que se guarda en Vault), `WHATSAPP_TEMPLATE_OFERTA_PRO` (nombre de la plantilla aprobada; sin ella la oferta va con botones y solo llega a pros que escribieron en las últimas 24 h) y `WHATSAPP_TEMPLATE_LANG` (`es` por defecto). Ver `claude/confia-plantillas-meta.md`.

## Bot del cliente (hito 3)

Línea `clientes`. Registro (nombre + consentimiento), pedido (servicio → sector → dirección → camino → día y hora → notas → resumen) y escritura de `requests`; al pedir arranca el despacho (abajo). Entradas reconocidas en el primer mensaje: `Quiero pedir {servicio} con {slug}` (deep link del catálogo: fija la pro y el servicio, `source_ref = pro:{slug}`) y `ref:{etiqueta}` (origen: `ref:ig`, `ref:qr-torre-alba`). `cancelar` abandona el pedido en curso o, con pedido abierto, pide confirmación y lo cancela.

## Despacho (hito 4)

Al pedir, el despachador (`lib/despacho`) ofrece la solicitud a una pro a la vez (`dispatch_next_offer`: preferida primero, luego por rating y respuesta, solo pros verificadas con bloque de disponibilidad libre y sin otra oferta pendiente). La pro responde **sí** o **no** en su línea; cualquier otra cosa se rebota. Con **sí** se crea el `job`, la pro recibe la dirección y la clienta la confirmación con foto de la pro; la sesión de la clienta pasa a `cita` (`cancelar`, `ayuda`, `pedir`). Con **no** o sin respuesta en `offer_ttl_min` (5 min) se pasa a la siguiente. Temporizadores (`settings`): a los 10 min "seguimos buscando"; a los 20 min, o antes si se acaban las candidatas, lista de otras horas (la clienta elige una, mantiene la suya o cancela); a los 30 min, o antes si tampoco hay otras horas, `sin_oferta` y aviso al equipo. Si la pro **preferida** dice no, se le pregunta a la clienta antes de seguir con otra.

Los temporizadores necesitan un tick por minuto: `POST /api/dispatch/tick` con `Authorization: Bearer $DISPATCH_SECRET`. La migración 0022 programa en pg_cron `cron_dispatch_tick()`, que llama a esa URL con pg_net leyendo dos secretos de Vault; sin ellos no hace nada. Para activarlo en `confia-prod`:

```sql
select vault.create_secret('https://<dominio-vercel>/api/dispatch/tick', 'dispatch_tick_url');
select vault.create_secret('<el mismo valor que DISPATCH_SECRET en Vercel>', 'dispatch_secret');
```

Disponibilidad de la pro, en su línea y en texto libre: `disponible mañana 9 a 1`, `disponible lunes de 2 a 6 y de 7 a 8`, `no disponible mañana`, `disponibilidad`. Sin bloques declarados no recibe ofertas.

## Desarrollo

```bash
npm install
npm run dev
npm run typecheck
npm test
```
