// Wires the relay to WhatsApp (both lines), Supabase storage and the database.

import { sendList, sendLocation, sendMediaById, sendMessage, sendImage, downloadMedia, uploadMedia, type Line } from '../whatsapp'
import { env } from '../env'
import { supabase } from '../supabase'
import { PHOTO_BUCKET, supabaseRelayDb } from './db'
import { Relay, type MediaBridge, type RelayDeps, type RelayOutbox } from './relay'

export { Relay, blockReason, parseLate, parseRating, ratingSections, CLIENT_RATING_STATE, RATE_PREFIX } from './relay'
export type { RelayDeps, RelayOutbox, MediaBridge, ForwardResult, LateResult } from './relay'
export type { RelayDb, JobCard } from './db'

function outbox(line: Line): RelayOutbox {
  return {
    text: (to, body) => sendMessage(to, body, line),
    list: (to, body, label, sections) => sendList(to, body, label, sections, line),
    media: (to, kind, id, caption, filename) => sendMediaById(to, kind, id, caption, filename, line),
    location: (to, loc) => sendLocation(to, loc, line),
    imageLink: (to, url, caption) => sendImage(to, url, caption, line),
  }
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

export const whatsappMediaBridge: MediaBridge = {
  async transfer(mediaId, mimeType, to) {
    const { bytes, mimeType: mime } = await downloadMedia(mediaId)
    return uploadMedia(bytes, mime || mimeType, to)
  },
  async storePhoto(mediaId, mimeType, jobId, messageId) {
    const { bytes, mimeType: mime } = await downloadMedia(mediaId)
    const type = mime || mimeType
    const path = `${jobId}/${messageId.replace(/[^A-Za-z0-9_-]/g, '')}.${EXT[type] ?? 'jpg'}`
    const { error } = await supabase().storage.from(PHOTO_BUCKET).upload(path, bytes, { contentType: type, upsert: true })
    if (error) throw new Error(`[relay] photo upload failed: ${error.message}`)
    return path
  },
}

export function productionRelayDeps(): RelayDeps {
  const team = env.teamAlertPhone()
  return {
    db: supabaseRelayDb,
    pros: outbox('pros'),
    clientes: outbox('clientes'),
    media: whatsappMediaBridge,
    now: () => new Date(),
    alertTeam: team ? (text) => sendMessage(team, text, 'pros') : undefined,
  }
}

let instance: Relay | undefined
export function relay(): Relay {
  return (instance ??= new Relay(productionRelayDeps()))
}
