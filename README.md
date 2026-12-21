# confiaWA

Confía Services · bot de WhatsApp (Next.js 15 + Supabase).

- `app/api/webhook/route.ts` — webhook de la Cloud API: verificación (GET), firma, deduplicación y máquina de estados del registro de la pro (POST).
- `lib/whatsapp.ts` — envío de mensajes por línea (`pros` / `clientes`) y verificación de firma.
- `lib/supabase.ts` — sesiones (`bot_sessions`), menús desde `categories` / `zones`, eventos crudos (`channel_events`), alta de pros.
- `lib/env.ts` — variables de entorno con nombres canónicos y fallbacks.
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

## Desarrollo

```bash
npm install
npm run dev
npx tsc --noEmit
```
