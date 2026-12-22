// The relay between a client and her pro (spec §2.10) and the hand-off into the close (§2.12).
//
// Both sides write to Confía's numbers; each message is forwarded to the other side with the sender's first name in
// front, so neither ever sees the other's number. Phone numbers and requests to call are blocked. Photos the pro sends
// are kept as the record of the finished work and shown to the client when the pro says *listo*.

import type { Incoming, Line, ListSection, Location, MediaKind } from '../whatsapp'
import { dateInTz, formatHour, formatWhen, localToIso, publicName } from '../clientes/format'
import type { BlockReason, DelayOutcome, JobCard, ProgressOutcome, ProgressStep, ReadyOutcome, RelayDb } from './db'

export interface RelayOutbox {
  text(to: string, body: string): Promise<void>
  list(to: string, body: string, buttonLabel: string, sections: ListSection[]): Promise<void>
  media(to: string, kind: MediaKind, mediaId: string, caption?: string, filename?: string): Promise<void>
  location(to: string, loc: Location): Promise<void>
  imageLink(to: string, url: string, caption?: string): Promise<void>
}

export interface MediaBridge {
  /** Makes media received on one line sendable from the other; returns the media id valid on `to`. */
  transfer(mediaId: string, mimeType: string, to: Line): Promise<string>
  /** Stores an image the pro sent as a photo of the finished work; returns the storage path. */
  storePhoto(mediaId: string, mimeType: string, jobId: string, messageId: string): Promise<string>
}

export interface RelayDeps {
  db: RelayDb
  pros: RelayOutbox
  clientes: RelayOutbox
  media: MediaBridge
  now(): Date
  alertTeam?(text: string): Promise<void>
}

export type ForwardResult =
  | { kind: 'sent' }
  | { kind: 'blocked'; reason: BlockReason }
  | { kind: 'unsupported' }
  | { kind: 'photo'; count: number }

export type LateResult = DelayOutcome | 'invalid'

/** Client session state the relay hands over when the pro says listo (lib/clientes/bot.ts S.cierreRating). */
export const CLIENT_RATING_STATE = 'cierre.rating'
export const RATE_PREFIX = 'rate:'

const COPY = {
  finished: (pro: string) => `${pro} marcó el trabajo como terminado.\n¿Cómo te fue? Califica del 1 al 5.`,
  rateLabel: 'Calificar',
  lateToClient: (pro: string, hour: string) => `${pro}: voy tarde, llego a las ${hour}.`,
  onWay: (pro: string, hour: string) => `${pro} va en camino a tu cita de las ${hour}.`,
  arrived: (pro: string) => `${pro} llegó.`,
}

const RATING_ROWS: { score: number; title: string; description: string }[] = [
  { score: 5, title: '★★★★★ 5', description: 'Excelente' },
  { score: 4, title: '★★★★ 4', description: 'Bien' },
  { score: 3, title: '★★★ 3', description: 'Regular' },
  { score: 2, title: '★★ 2', description: 'Mal' },
  { score: 1, title: '★ 1', description: 'Muy mal' },
]

/** The 1–5 list both sides answer; ids are `rate:<n>`. */
export function ratingSections(): ListSection[] {
  return [{ rows: RATING_ROWS.map((r) => ({ id: `${RATE_PREFIX}${r.score}`, title: r.title, description: r.description })) }]
}

/** A tapped row or a typed digit → 1..5, else null. */
export function parseRating(replyId: string | null, text: string): number | null {
  const raw = replyId?.startsWith(RATE_PREFIX) ? replyId.slice(RATE_PREFIX.length) : text.trim()
  const n = /^[1-5]$/.test(raw) ? parseInt(raw, 10) : null
  return n
}

/**
 * Mirrors relay_block_reason() in the database, a little stricter: any run of ten or more digits reads as a phone
 * number, whatever the prefix.
 */
export function blockReason(text: string): BlockReason | null {
  if (/8[024]9[\s.-]?\d{3}[\s.-]?\d{4}/.test(text)) return 'telefono'
  if (/(?:\d[\s.\-()]*){10,}/.test(text)) return 'telefono'
  if (/(ll[aá]m|n[uú]mero|whats|tel[eé]fono|cel\b|celular)/i.test(text)) return 'llamada'
  return null
}

/** "voy tarde, 3:30" · "voy tarde 3:30pm" · "llego a las 4" → the new local start on the job's day, or null. */
export function parseLate(text: string, scheduledAtIso: string): string | null {
  const m = /(?:voy tarde|llego tarde|llego|me retraso|retraso)[,\s]*(?:como\s+)?(?:a las\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.?m\.?|p\.?m\.?)?/i.exec(text)
  if (!m) return null
  let h = parseInt(m[1], 10)
  const min = m[2] ? parseInt(m[2], 10) : 0
  if (h > 23 || min > 59) return null
  const suffix = m[3]?.toLowerCase()
  const date = dateInTz(new Date(scheduledAtIso))
  if (suffix) {
    if (suffix.startsWith('p') && h < 12) h += 12
    if (suffix.startsWith('a') && h === 12) h = 0
  } else if (h <= 12) {
    // No am/pm: the first reading at or after the original start, on the same day.
    const scheduled = new Date(scheduledAtIso).getTime()
    const morning = new Date(localToIso(date, hhmm(h % 12, min))).getTime()
    const afternoon = new Date(localToIso(date, hhmm((h % 12) + 12, min))).getTime()
    h = morning >= scheduled ? h % 12 : (h % 12) + 12
    if (morning < scheduled && afternoon < scheduled) h = (h % 12) + 12
  }
  return localToIso(date, hhmm(h, min))
}

function hhmm(h: number, m: number): string {
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

const waId = (phone: string) => phone.replace(/^\+/, '')
const firstName = (s: string) => s.trim().split(/\s+/)[0] || s

export class Relay {
  constructor(private readonly deps: RelayDeps) {}
  private get db() { return this.deps.db }

  /** A client message inside her appointment, to the pro. */
  async fromClient(job: JobCard, m: Incoming): Promise<ForwardResult> {
    return this.forward(job, m, 'cliente_a_pro', firstName(job.clientName), waId(job.proPhone), this.deps.pros, 'pros')
  }

  /** A pro message inside her appointment, to the client. Images are kept as photos of the work instead. */
  async fromPro(job: JobCard, m: Incoming): Promise<ForwardResult> {
    if (m.media?.kind === 'image') {
      const path = await this.deps.media.storePhoto(m.media.id, m.media.mimeType, job.jobId, m.id)
      const count = await this.db.addJobPhoto(job.jobId, path)
      await this.db.recordMessage({ jobId: job.jobId, direction: 'pro_a_cliente', type: 'image', body: m.media.caption || null, mediaRef: path, externalInId: m.id })
      return { kind: 'photo', count }
    }
    if (!job.clientWa) return { kind: 'unsupported' }
    return this.forward(job, m, 'pro_a_cliente', firstName(publicName(job.proName)), job.clientWa, this.deps.clientes, 'clientes')
  }

  private async forward(
    job: JobCard, m: Incoming, direction: 'cliente_a_pro' | 'pro_a_cliente', prefix: string, to: string, out: RelayOutbox, line: Line,
  ): Promise<ForwardResult> {
    const text = m.text.trim()
    if (m.media) {
      const blocked = m.media.caption ? blockReason(m.media.caption) : null
      if (blocked) {
        await this.db.recordMessage({ jobId: job.jobId, direction, type: m.media.kind, body: m.media.caption, externalInId: m.id, blocked })
        return { kind: 'blocked', reason: blocked }
      }
      const id = await this.deps.media.transfer(m.media.id, m.media.mimeType, line)
      const caption = m.media.kind === 'audio' || m.media.kind === 'sticker' ? undefined : `${prefix}: ${m.media.caption}`.replace(/: $/, '')
      await out.media(to, m.media.kind, id, caption, m.media.filename)
      await this.db.recordMessage({ jobId: job.jobId, direction, type: m.media.kind, body: m.media.caption || null, mediaRef: id, externalInId: m.id })
      return { kind: 'sent' }
    }
    if (m.location) {
      await out.text(to, `${prefix}: ubicación`)
      await out.location(to, m.location)
      await this.db.recordMessage({ jobId: job.jobId, direction, type: 'location', body: m.location.address ?? m.location.name ?? null, mediaRef: `${m.location.lat},${m.location.lng}`, externalInId: m.id })
      return { kind: 'sent' }
    }
    if (!text) return { kind: 'unsupported' }
    const blocked = blockReason(text)
    if (blocked) {
      await this.db.recordMessage({ jobId: job.jobId, direction, type: 'text', body: text, externalInId: m.id, blocked })
      return { kind: 'blocked', reason: blocked }
    }
    await out.text(to, `${prefix}: ${text}`)
    await this.db.recordMessage({ jobId: job.jobId, direction, type: 'text', body: text, externalInId: m.id })
    return { kind: 'sent' }
  }

  /** The pro says listo: the job waits for the client, who gets the photos and the 1–5 list. */
  async listo(job: JobCard): Promise<ReadyOutcome> {
    const outcome = await this.db.markReady(job.jobId)
    if (outcome !== 'ok') return outcome
    if (job.clientWa) {
      const pro = publicName(job.proName)
      for (const url of await this.db.photoLinks(job.jobId)) await this.deps.clientes.imageLink(job.clientWa, url)
      await this.deps.clientes.list(job.clientWa, COPY.finished(pro), COPY.rateLabel, ratingSections())
      await this.db.recordMessage({ jobId: job.jobId, direction: 'bot_a_cliente', type: 'text', body: COPY.finished(pro) })
      await this.db.setClientSession(job.clientWa, job.clientId, CLIENT_RATING_STATE, {
        client_id: job.clientId, first_name: job.clientName, job_id: job.jobId, pro_name: pro,
      })
    }
    return 'ok'
  }

  /** "voy tarde, 3:30": moves the start and tells the client; no confirmation asked (§2.10). */
  async late(job: JobCard, text: string): Promise<LateResult> {
    const at = parseLate(text, job.scheduledAt)
    if (!at) return 'invalid'
    const outcome = await this.db.delayJob(job.jobId, at)
    if (outcome !== 'ok') return outcome
    if (job.clientWa) {
      const body = COPY.lateToClient(firstName(publicName(job.proName)), formatHour(at))
      await this.deps.clientes.text(job.clientWa, body)
      await this.db.recordMessage({ jobId: job.jobId, direction: 'pro_a_cliente', type: 'text', body })
    }
    return 'ok'
  }

  /** "en camino" / "llegué": the client hears it in plain words; nothing to confirm (hito 7). */
  async progress(job: JobCard, step: ProgressStep): Promise<ProgressOutcome> {
    const outcome = await this.db.progress(job.jobId, step)
    if (outcome !== 'ok') return outcome
    if (job.clientWa) {
      const pro = firstName(publicName(job.proName))
      const body = step === 'en_camino' ? COPY.onWay(pro, formatHour(job.scheduledAt)) : COPY.arrived(pro)
      await this.deps.clientes.text(job.clientWa, body)
      await this.db.recordMessage({ jobId: job.jobId, direction: 'bot_a_cliente', type: 'text', body })
    }
    return 'ok'
  }

  /** "Mañana 10:00 am" style wording for messages about the appointment. */
  when(job: JobCard): string {
    return formatWhen(job.scheduledAt, dateInTz(this.deps.now()))
  }
}
