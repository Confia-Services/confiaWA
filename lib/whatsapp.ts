import { createHmac, timingSafeEqual } from 'crypto'
import { env } from './env'

/** The two WhatsApp numbers of Confía (CLAUDE.md §5). */
export type Line = 'pros' | 'clientes'

const GRAPH_VERSION = 'v21.0'

function phoneIdFor(line: Line): string {
  if (line === 'clientes') {
    const id = env.whatsappPhoneIdClientes()
    if (id) return id
    console.warn('[WA] WHATSAPP_PHONE_ID_CLIENTES is not set; sending through the pros line')
  }
  return env.whatsappPhoneIdPros()
}

/** Which line received a webhook payload, from the phone_number_id Meta puts in metadata. */
export function lineForPhoneId(phoneNumberId: string | undefined): Line {
  const clientes = env.whatsappPhoneIdClientes()
  if (phoneNumberId && clientes && phoneNumberId === clientes) return 'clientes'
  return 'pros'
}

export async function sendMessage(to: string, body: string, line: Line = 'pros'): Promise<void> {
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${phoneIdFor(line)}/messages`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.whatsappToken()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'text',
      text: { body },
    }),
  })

  if (!res.ok) {
    const err = await res.text()
    console.error(`[WA] Failed to send to ${to} via ${line}:`, err)
  }
}

let warnedNoSecret = false

/**
 * Verifies Meta's X-Hub-Signature-256 header (HMAC-SHA256 of the raw body with the app secret).
 * When WHATSAPP_APP_SECRET is not configured the check is skipped and a warning is logged once,
 * so a deployment without the secret keeps working but is visibly unprotected.
 */
export function verifySignature(rawBody: string, header: string | null): boolean {
  const secret = env.whatsappAppSecret()
  if (!secret) {
    if (!warnedNoSecret) {
      warnedNoSecret = true
      console.warn('[WA] WHATSAPP_APP_SECRET is not set; webhook signatures are NOT verified')
    }
    return true
  }
  if (!header || !header.startsWith('sha256=')) return false
  const given = header.slice('sha256='.length)
  if (!/^[0-9a-f]{64}$/i.test(given)) return false
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')
  return timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(expected, 'hex'))
}
