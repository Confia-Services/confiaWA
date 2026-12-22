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
  // WhatsApp number (digits, no +) that receives an internal alert for each new request while dispatch is manual.
  teamAlertPhone: () => read(['TEAM_ALERT_PHONE'], false),
}
