// Central access to environment variables.
// Canonical names are the ones in .env.example. The names used by the first
// deployment are accepted as fallbacks (with a one-time warning) so the rename
// in Vercel can happen without downtime.

const warned = new Set<string>()

function read(names: string[], required: true): string
function read(names: string[], required: false): string | undefined
function read(names: string[], required: boolean): string | undefined {
  for (let i = 0; i < names.length; i++) {
    const value = process.env[names[i]]
    if (value) {
      if (i > 0 && !warned.has(names[i])) {
        warned.add(names[i])
        console.warn(`[env] ${names[i]} is deprecated; rename it to ${names[0]}`)
      }
      return value
    }
  }
  if (required) throw new Error(`[env] Missing required variable ${names[0]}`)
  return undefined
}

export const env = {
  supabaseUrl: () => read(['SUPABASE_URL'], true),
  supabaseServiceRoleKey: () => read(['SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SERVICE_KEY'], true),
  whatsappToken: () => read(['WHATSAPP_TOKEN'], true),
  whatsappPhoneIdPros: () => read(['WHATSAPP_PHONE_ID_PROS', 'WHATSAPP_PHONE_ID'], true),
  whatsappPhoneIdClientes: () => read(['WHATSAPP_PHONE_ID_CLIENTES'], false),
  whatsappVerifyToken: () => read(['WHATSAPP_VERIFY_TOKEN', 'WEBHOOK_VERIFY_TOKEN'], true),
  // Meta app secret, used to verify X-Hub-Signature-256 on incoming webhooks.
  whatsappAppSecret: () => read(['WHATSAPP_APP_SECRET'], false),
  // Public base URL of the catalog pages (/pros, /pro/{slug}). Unset → the bot never offers "Ver profesionales".
  catalogBaseUrl: () => read(['CATALOG_BASE_URL'], false),
  // Clientes WhatsApp number (digits, no +) for the wa.me buttons of the catalog pages. Unset → pages render without buttons.
  whatsappNumberClientes: () => read(['WHATSAPP_NUMBER_CLIENTES'], false),
  // WhatsApp number (digits, no +) that receives internal alerts: new requests, confirmations, escalations.
  teamAlertPhone: () => read(['TEAM_ALERT_PHONE'], false),
  // Shared secret for POST /api/dispatch/tick (called every minute by pg_cron → pg_net, or by a Vercel cron). Unset → 503.
  dispatchSecret: () => read(['DISPATCH_SECRET'], false),
  // Name of the approved template that carries an offer to a pro outside the 24 h window (spec §6 `oferta_pro`).
  // Unset → the offer goes as interactive buttons, which Meta only delivers inside the 24 h window.
  templateOfertaPro: () => read(['WHATSAPP_TEMPLATE_OFERTA_PRO'], false),
  // Reminders (hito 7, spec §6): `recordatorio_cita` (both lines) and `recordatorio_rating` (clientes). Unset → plain messages.
  templateRecordatorioCita: () => read(['WHATSAPP_TEMPLATE_RECORDATORIO_CITA'], false),
  templateRecordatorioRating: () => read(['WHATSAPP_TEMPLATE_RECORDATORIO_RATING'], false),
  templateLang: () => read(['WHATSAPP_TEMPLATE_LANG'], false) ?? 'es',
}
