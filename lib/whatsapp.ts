import { createHmac, timingSafeEqual } from 'crypto'
import { env } from './env'

/** The two WhatsApp numbers of Confía (CLAUDE.md §5). */
export type Line = 'pros' | 'clientes'

const GRAPH_VERSION = 'v21.0'

// Cloud API limits for interactive messages.
const BUTTON_TITLE_MAX = 20
const ROW_TITLE_MAX = 24
const ROW_DESCRIPTION_MAX = 72
const SECTION_TITLE_MAX = 24
const BODY_MAX = 1024
export const MAX_BUTTONS = 3
export const MAX_LIST_ROWS = 10

export type Button = { id: string; title: string }
export type ListRow = { id: string; title: string; description?: string }
export type ListSection = { title?: string; rows: ListRow[] }

/**
 * True while both audiences share one WhatsApp number: WHATSAPP_PHONE_ID_CLIENTES unset or equal to the pros id.
 * Sending is unaffected (both lines post through the same number); the webhook then routes by sender instead of by number.
 */
export function singleNumber(): boolean {
  const clientes = env.whatsappPhoneIdClientes()
  return !clientes || clientes === env.whatsappPhoneIdPros()
}

function phoneIdFor(line: Line): string {
  if (line === 'clientes') {
    const id = env.whatsappPhoneIdClientes()
    if (id) return id
  }
  return env.whatsappPhoneIdPros()
}

/** Which line received a webhook payload, from the phone_number_id Meta puts in metadata. With one number, everything is 'pros'. */
export function lineForPhoneId(phoneNumberId: string | undefined): Line {
  if (singleNumber()) return 'pros'
  return phoneNumberId && phoneNumberId === env.whatsappPhoneIdClientes() ? 'clientes' : 'pros'
}

function clip(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + '…'
}

async function post(line: Line, to: string, payload: Record<string, unknown>): Promise<void> {
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${phoneIdFor(line)}/messages`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.whatsappToken()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ messaging_product: 'whatsapp', to, ...payload }),
  })
  if (!res.ok) {
    const err = await res.text()
    console.error(`[WA] Failed to send to ${to} via ${line}:`, err)
  }
}

export async function sendMessage(to: string, body: string, line: Line = 'pros'): Promise<void> {
  await post(line, to, { type: 'text', text: { body: clip(body, 4096) } })
}

/** Up to three reply buttons. Titles are cut to the API limit (20 chars). */
export async function sendButtons(to: string, body: string, buttons: Button[], line: Line): Promise<void> {
  await post(line, to, {
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: clip(body, BODY_MAX) },
      action: {
        buttons: buttons.slice(0, MAX_BUTTONS).map((b) => ({
          type: 'reply',
          reply: { id: b.id, title: clip(b.title, BUTTON_TITLE_MAX) },
        })),
      },
    },
  })
}

/** A list message: up to ten rows across its sections. */
export async function sendList(to: string, body: string, buttonLabel: string, sections: ListSection[], line: Line): Promise<void> {
  let budget = MAX_LIST_ROWS
  const out = []
  for (const s of sections) {
    if (budget <= 0) break
    const rows = s.rows.slice(0, budget)
    budget -= rows.length
    if (rows.length === 0) continue
    out.push({
      ...(s.title ? { title: clip(s.title, SECTION_TITLE_MAX) } : {}),
      rows: rows.map((r) => ({
        id: r.id,
        title: clip(r.title, ROW_TITLE_MAX),
        ...(r.description ? { description: clip(r.description, ROW_DESCRIPTION_MAX) } : {}),
      })),
    })
  }
  await post(line, to, {
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: clip(body, BODY_MAX) },
      action: { button: clip(buttonLabel, BUTTON_TITLE_MAX), sections: out },
    },
  })
}

/**
 * A template approved in Meta: the only way to start a conversation outside the 24 h window (spec §6).
 * Body parameters go in order; quick-reply payloads come back as `button.payload` on the reply.
 */
export async function sendTemplate(
  to: string, name: string, lang: string, bodyParams: string[], buttonPayloads: string[], line: Line,
): Promise<void> {
  const components: Record<string, unknown>[] = []
  if (bodyParams.length) {
    // Parameters cannot carry newlines, tabs or 4+ consecutive spaces.
    components.push({ type: 'body', parameters: bodyParams.map((t) => ({ type: 'text', text: t.replace(/\s+/g, ' ').trim() })) })
  }
  buttonPayloads.forEach((payload, index) =>
    components.push({ type: 'button', sub_type: 'quick_reply', index: String(index), parameters: [{ type: 'payload', payload }] }),
  )
  await post(line, to, { type: 'template', template: { name, language: { code: lang }, components } })
}

/** An image by public URL, with an optional caption (the pro's photo on the confirmation, spec §2.9). */
export async function sendImage(to: string, url: string, caption: string | undefined, line: Line): Promise<void> {
  await post(line, to, { type: 'image', image: { link: url, ...(caption ? { caption: clip(caption, BODY_MAX) } : {}) } })
}

/** Media kinds a message can carry; the relay (hito 5) forwards all of them. */
export type MediaKind = 'image' | 'audio' | 'video' | 'document' | 'sticker'

/** Media already uploaded to the sending line (see uploadMedia). Audio and stickers take no caption. */
export async function sendMediaById(to: string, kind: MediaKind, mediaId: string, caption: string | undefined, filename: string | undefined, line: Line): Promise<void> {
  const withCaption = kind !== 'audio' && kind !== 'sticker' && caption
  await post(line, to, {
    type: kind,
    [kind]: { id: mediaId, ...(withCaption ? { caption: clip(caption, BODY_MAX) } : {}), ...(kind === 'document' && filename ? { filename } : {}) },
  })
}

export type Location = { lat: number; lng: number; name?: string; address?: string }

export async function sendLocation(to: string, loc: Location, line: Line): Promise<void> {
  await post(line, to, { type: 'location', location: { latitude: loc.lat, longitude: loc.lng, ...(loc.name ? { name: loc.name } : {}), ...(loc.address ? { address: loc.address } : {}) } })
}

/** Fetches the bytes of a media id Meta delivered in a webhook (the URL it hands out is valid for minutes). */
export async function downloadMedia(mediaId: string): Promise<{ bytes: Buffer; mimeType: string }> {
  const headers = { Authorization: `Bearer ${env.whatsappToken()}` }
  const meta = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${mediaId}`, { headers })
  if (!meta.ok) throw new Error(`[WA] media ${mediaId}: metadata ${meta.status}`)
  const info = (await meta.json()) as { url: string; mime_type: string }
  const file = await fetch(info.url, { headers })
  if (!file.ok) throw new Error(`[WA] media ${mediaId}: download ${file.status}`)
  return { bytes: Buffer.from(await file.arrayBuffer()), mimeType: info.mime_type }
}

/** Uploads bytes to a line so they can be sent from it; returns the new media id. Media ids are per line, hence the copy. */
export async function uploadMedia(bytes: Buffer, mimeType: string, line: Line): Promise<string> {
  const form = new FormData()
  form.append('messaging_product', 'whatsapp')
  form.append('type', mimeType)
  form.append('file', new Blob([new Uint8Array(bytes)], { type: mimeType }), 'media')
  const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${phoneIdFor(line)}/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.whatsappToken()}` },
    body: form,
  })
  if (!res.ok) throw new Error(`[WA] upload to ${line}: ${res.status} ${await res.text()}`)
  const data = (await res.json()) as { id: string }
  return data.id
}

// ---------------------------------------------------------------------------
// Incoming messages
// ---------------------------------------------------------------------------

/** What the bots work with, whatever the WhatsApp message type was. */
export type Incoming = {
  id: string
  from: string
  type: string
  /** Text typed by the user, or the title of the button/row they tapped. Empty for media. */
  text: string
  /** Id of the button or list row tapped, null for typed text and media. */
  replyId: string | null
  /** Image, audio, video, document or sticker: the media id to download, its mime type and any caption/filename. */
  media?: { kind: MediaKind; id: string; mimeType: string; caption: string; filename?: string }
  location?: Location
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function parseIncoming(message: any): Incoming {
  const base = { id: String(message?.id ?? ''), from: String(message?.from ?? ''), type: String(message?.type ?? '') }
  switch (base.type) {
    case 'text':
      return { ...base, text: String(message.text?.body ?? '').trim(), replyId: null }
    case 'interactive': {
      const i = message.interactive ?? {}
      const reply = i.type === 'button_reply' ? i.button_reply : i.type === 'list_reply' ? i.list_reply : null
      return { ...base, text: String(reply?.title ?? '').trim(), replyId: reply?.id ? String(reply.id) : null }
    }
    case 'button': // quick reply on a template message
      return { ...base, text: String(message.button?.text ?? '').trim(), replyId: message.button?.payload ? String(message.button.payload) : null }
    case 'image': case 'audio': case 'video': case 'document': case 'sticker': {
      const m = message[base.type] ?? {}
      return {
        ...base, text: '', replyId: null,
        media: { kind: base.type as MediaKind, id: String(m.id ?? ''), mimeType: String(m.mime_type ?? ''), caption: String(m.caption ?? '').trim(), ...(m.filename ? { filename: String(m.filename) } : {}) },
      }
    }
    case 'location': {
      const l = message.location ?? {}
      return { ...base, text: '', replyId: null, location: { lat: Number(l.latitude), lng: Number(l.longitude), ...(l.name ? { name: String(l.name) } : {}), ...(l.address ? { address: String(l.address) } : {}) } }
    }
    default:
      return { ...base, text: '', replyId: null }
  }
}

/** Something the relay can forward: text, a media file or a location. */
export function isRelayable(m: Incoming): boolean {
  return (isTextLike(m) && m.text !== '') || !!m.media || !!m.location
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export function isTextLike(m: Incoming): boolean {
  return m.type === 'text' || m.type === 'interactive' || m.type === 'button'
}

// ---------------------------------------------------------------------------
// Signature
// ---------------------------------------------------------------------------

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
