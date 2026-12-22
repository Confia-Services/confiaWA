# confiaWA

Confía Services · bot de WhatsApp (Next.js 15 + Supabase).

- `app/api/webhook/route.ts` — webhook de la Cloud API: verificación (GET), firma, deduplicación, y reparto por línea: registro de la pro (números) o bot del cliente (POST).
- `lib/clientes/` — bot del cliente (spec §2.1–2.8): `bot.ts` máquina de estados con botones y listas, `db.ts` acceso a Supabase detrás de una interfaz, `format.ts` fechas/horas/precios en español, `index.ts` cableado real.
- `lib/whatsapp.ts` — envío de texto, botones y listas por línea (`pros` / `clientes`), normalización de mensajes entrantes y verificación de firma.
- `lib/supabase.ts` — sesiones (`bot_sessions`), menús desde `categories` / `zones`, eventos crudos (`channel_events`), alta de pros.
- `lib/env.ts` — variables de entorno con nombres canónicos y fallbacks.
- `tests/` — pruebas del flujo del cliente con base de datos y WhatsApp falsos (`npm test`).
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

Opcionales: `CATALOG_BASE_URL` (sin ella el bot nunca ofrece "Ver profesionales"; la página llega en el hito 6) y `TEAM_ALERT_PHONE` (número que recibe un aviso por la línea de pros con cada pedido nuevo mientras el despacho es manual).

## Bot del cliente (hito 3)

Línea `clientes`. Registro (nombre + consentimiento), pedido (servicio → sector → dirección → camino → día y hora → notas → resumen) y escritura de `requests` con `status = 'abierta'`. Sin despacho todavía: el equipo confirma a mano. Entradas reconocidas en el primer mensaje: `Quiero pedir {servicio} con {slug}` (deep link del catálogo: fija la pro y el servicio, `source_ref = pro:{slug}`) y `ref:{etiqueta}` (origen: `ref:ig`, `ref:qr-torre-alba`). `cancelar` abandona el pedido en curso o, con pedido abierto, pide confirmación y lo cancela.

## Desarrollo

```bash
npm install
npm run dev
npm run typecheck
npm test
```
