// What a registered pro does on the pros line after her registration (hitos 4–5): answer an offer with sí/no,
// declare availability, talk to her client through the relay, say *listo* with photos, report a delay, and rate
// the client after the job. Registration itself stays in app/api/webhook/route.ts.

import type { Incoming, ListSection } from '../whatsapp'
import { addDays, dateInTz, formatDayLong, formatHour, formatPrice, formatWhen, localToIso, normalize } from '../clientes/format'
import type { JobCard } from '../despacho/db'
import { parseRating, ratingSections, type ForwardResult, type LateResult } from '../relay/relay'
import type { ProgressOutcome, ProgressStep, ReadyOutcome } from '../relay/db'
import { parseAvailability, type Range } from './availability'

export type ProInfo = { id: string; phone: string; displayName: string; status: string }
export type Block = { startsAt: string; endsAt: string }
export type ProSession = { state: string; context: Record<string, unknown> }
export type PaymentStatus = 'pago' | 'tardo' | 'no_pago'

export interface ProDb {
  proByWa(waId: string): Promise<ProInfo | null>
  /** Declares a block, merged with whatever it overlaps (SQL set_availability). Returns the resulting block. */
  setAvailability(proId: string, startsAt: string, endsAt: string): Promise<Block>
  clearAvailability(proId: string, date: string): Promise<number>
  /** Her blocks that end after `fromIso`, soonest first. */
  availability(proId: string, fromIso: string): Promise<Block[]>
  /** Her open appointment (aceptado / activo), if any. */
  openJob(proId: string): Promise<JobCard | null>
  getProSession(waId: string): Promise<ProSession | null>
  saveProSession(waId: string, proId: string, state: string, context: Record<string, unknown>): Promise<void>
  /** 1–5 for the client and how she paid (internal, CLAUDE.md §5). */
  rateClient(jobId: string, score: number): Promise<void>
  recordPayment(jobId: string, status: PaymentStatus): Promise<void>
}

export interface ProBotDeps {
  db: ProDb
  wa: {
    text(to: string, body: string): Promise<void>
    buttons?(to: string, body: string, buttons: { id: string; title: string }[]): Promise<void>
    list?(to: string, body: string, buttonLabel: string, sections: ListSection[]): Promise<void>
  }
  now(): Date
  /** The dispatcher's answer path: true when the text resolved a pending offer. */
  offerReply?(pro: { id: string; phone: string }, text: string): Promise<boolean>
  /** The relay (hito 5). Without it a pro with an open job only gets the commands. */
  relay?: {
    fromPro(job: JobCard, m: Incoming): Promise<ForwardResult>
    listo(job: JobCard): Promise<ReadyOutcome>
    late(job: JobCard, text: string): Promise<LateResult>
    progress(job: JobCard, step: ProgressStep): Promise<ProgressOutcome>
  }
  alertTeam?(text: string): Promise<void>
  /** Single-number mode: one line appended to *ayuda* telling a pro how to switch to her client chat. */
  roleHint?: string
}

/** Pro-side session states (bot_sessions, line pros). Anything else counts as idle. */
export const P = {
  ratingCliente: 'cierre.rating_cliente',
  pago: 'cierre.pago',
  idle: 'idle',
} as const

const PAY = {
  pago: { id: 'pay:pago', title: 'Sí, pagó' },
  tardo: { id: 'pay:tardo', title: 'Tardó' },
  noPago: { id: 'pay:no_pago', title: 'No pagó' },
}

const DAYS_SHOWN = 7

const MSG = {
  help: (verified: boolean) =>
    (verified
      ? 'Soy Confía. Cuando haya una solicitud que encaje con tu disponibilidad te la enviamos aquí y respondes *sí* o *no*.\n\n'
      : 'Tu registro está en revisión; te avisamos cuando esté verificado. Mientras tanto puedes dejar lista tu disponibilidad.\n\n') +
    'Para declarar tu disponibilidad escribe, por ejemplo:\n' +
    '• *disponible mañana 9 a 1*\n' +
    '• *disponible lunes de 2 a 6*\n' +
    '• *no disponible mañana*\n' +
    '• *disponibilidad* para ver tu semana',
  helpInJob: (client: string) =>
    `Estás en una cita con ${client}: lo que escribas aquí se lo pasamos a ella. Comandos: *cita* (los datos), *en camino* y *llegué* (le avisamos), *voy tarde, 3:30* (nueva hora), fotos del trabajo y *listo* al terminar, *ayuda* para nuestro equipo.`,
  set: (day: string, ranges: Range[]) => `Anotado: ${day} ${ranges.map((r) => `${hour(r.start)} – ${hour(r.end)}`).join(' y ')}.`,
  cleared: (day: string) => `Listo: sin disponibilidad ${day}.`,
  nothingToClear: (day: string) => `No tenías disponibilidad declarada ${day}.`,
  invalidHours: 'No entendí las horas. Escribe, por ejemplo: *disponible mañana 9 a 1* o *disponible hoy de 2 a 6*.',
  invalidDay: 'No entendí el día. Escribe, por ejemplo: *no disponible mañana* o *no disponible lunes*.',
  show: (lines: string[]) => (lines.length ? `Tu disponibilidad:\n${lines.join('\n')}` : 'No tienes disponibilidad declarada. Escribe, por ejemplo: *disponible mañana 9 a 1*.'),
  noMediaOutsideJob: 'Fuera de una cita solo puedo leer texto.',
  noJob: 'No tienes ninguna cita abierta ahora mismo.',
  // inside a job
  cita: (c: JobCard, when: string) => {
    const lines = [`Tu cita: ${c.serviceName} · ${when} · ${c.zoneName}.`, `Clienta: ${c.clientName}.`, `Dirección: ${c.addressLine ?? 'pendiente'}.`]
    if (c.notes) lines.push(`Notas: ${c.notes}`)
    lines.push(`Precio: ${formatPrice(c.price)}, te lo paga la clienta al terminar.`)
    return lines.join('\n')
  },
  helpRequested: 'Nuestro equipo te escribe en breve.',
  blocked: 'Por seguridad, las conversaciones con la clienta se mantienen aquí. Si necesitas algo urgente, escribe *ayuda*.',
  unsupported: 'Por aquí puedo pasarle a la clienta texto, audios, videos y tu ubicación. Las fotos que mandes se guardan como fotos del trabajo.',
  photoSaved: (n: number) => `Foto guardada (${n}). Cuando termines, escribe *listo*.`,
  listoNoPhotos: 'Antes de *listo*, manda al menos una foto del trabajo terminado.',
  listoNotOpen: 'Esa cita ya no está abierta.',
  listoDone: (client: string) => `Listo. Le avisamos a ${client} para que califique.\n¿Cómo te fue con ella? Califica del 1 al 5.`,
  rateLabel: 'Calificar',
  rateAgain: (client: string) => `¿Cómo te fue con ${client}? Califica del 1 al 5.`,
  askPayment: (client: string) => `¿Te pagó ${client}?`,
  thanks: 'Gracias. Quedas libre para la próxima solicitud.',
  lateOk: (hour: string, client: string) => `Anotado: nueva hora ${hour}. Se lo avisamos a ${client}.`,
  lateOverlap: 'A esa hora tienes otra cita. Dime otra hora: *voy tarde, 3:30*.',
  lateInvalid: 'Dime la hora nueva, por ejemplo: *voy tarde, 3:30*.',
  onWayOk: (client: string) => `Anotado. Le avisamos a ${client} que vas en camino.`,
  arrivedOk: (client: string) => `Anotado. Le avisamos a ${client} que llegaste.`,
  progressAlready: 'Ya lo habíamos anotado.',
}

function hour(hhmm: string): string {
  return formatHour(localToIso('2026-01-01', hhmm))
}

const LATE = /^(voy tarde|llego tarde|llego|me retraso|retraso)\b/
const ON_WAY = /^(en camino|voy en camino|ya voy|saliendo|ya sali|salgo)\b/
const ARRIVED = /^(llegue|ya llegue|estoy aqui|estoy abajo|ya estoy aqui|estoy en la puerta)\b/

/**
 * True when the sender is a registered pro and the message was handled here. False → not a pro (the webhook
 * continues with the registration flow).
 */
export async function handleProMessage(m: Incoming, deps: ProBotDeps): Promise<boolean> {
  const pro = await deps.db.proByWa(m.from)
  if (!pro) return false
  const to = m.from
  const text = m.text.trim()
  const t = normalize(text)
  const say = (body: string) => deps.wa.text(to, body)

  // 1. An answer to a pending offer wins over everything.
  if (text && deps.offerReply && (await deps.offerReply({ id: pro.id, phone: pro.phone }, text))) return true

  // 2. Closing her side of a finished job (rating the client, how she paid).
  const session = await deps.db.getProSession(to)
  if (session?.state === P.ratingCliente || session?.state === P.pago) {
    await onClosing(m, deps, pro, session)
    return true
  }

  // 3. Availability commands work at any time.
  const today = dateInTz(deps.now())
  const cmd = text ? parseAvailability(text, today) : null
  if (cmd && cmd.kind !== 'help') {
    await onAvailability(cmd, deps, pro, to, today)
    return true
  }

  // 4. Inside an appointment: commands, photos, and the relay.
  const job = await deps.db.openJob(pro.id)
  if (job) {
    await onJob(m, deps, pro, job)
    return true
  }

  if (m.media || m.location) {
    await say(MSG.noMediaOutsideJob)
    return true
  }
  if (t === 'cita' || t === 'listo' || LATE.test(t) || ON_WAY.test(t) || ARRIVED.test(t)) {
    await say(MSG.noJob)
    return true
  }
  await say(MSG.help(pro.status === 'verificada') + (deps.roleHint ? `\n\n${deps.roleHint}` : ''))
  return true
}

async function onAvailability(cmd: NonNullable<ReturnType<typeof parseAvailability>>, deps: ProBotDeps, pro: ProInfo, to: string, today: string) {
  const say = (body: string) => deps.wa.text(to, body)
  if (cmd.kind === 'help') return say(MSG.help(pro.status === 'verificada') + (deps.roleHint ? `\n\n${deps.roleHint}` : ''))
  if (cmd.kind === 'invalid') return say(cmd.reason === 'day' ? MSG.invalidDay : MSG.invalidHours)
  if (cmd.kind === 'show') {
    const blocks = await deps.db.availability(pro.id, deps.now().toISOString())
    const limit = addDays(today, DAYS_SHOWN)
    const lines = blocks
      .filter((b) => dateInTz(new Date(b.startsAt)) < limit)
      .map((b) => `${capitalize(formatDayLong(dateInTz(new Date(b.startsAt)), today))}: ${formatHour(b.startsAt)} – ${formatHour(b.endsAt)}`)
    return say(MSG.show(lines))
  }
  if (cmd.kind === 'clear') {
    const n = await deps.db.clearAvailability(pro.id, cmd.date)
    const day = formatDayLong(cmd.date, today)
    return say(n > 0 ? MSG.cleared(day) : MSG.nothingToClear(day))
  }
  for (const r of cmd.ranges) {
    await deps.db.setAvailability(pro.id, localToIso(cmd.date, r.start), localToIso(cmd.date, r.end))
  }
  return say(MSG.set(formatDayLong(cmd.date, today), cmd.ranges))
}

async function onJob(m: Incoming, deps: ProBotDeps, pro: ProInfo, job: JobCard) {
  const to = m.from
  const say = (body: string) => deps.wa.text(to, body)
  const t = normalize(m.text)
  const client = firstName(job.clientName)
  const when = formatWhen(job.scheduledAt, dateInTz(deps.now()))

  if (t === 'cita' || t === 'mi cita') return say(MSG.cita(job, when))
  if (t === 'ayuda') {
    if (deps.alertTeam) await deps.alertTeam(`Ayuda (pro): ${pro.displayName} · cita ${when} con ${job.clientName}\njob ${job.jobId}`)
    return say(MSG.helpRequested)
  }
  if (!deps.relay) return say(MSG.helpInJob(client))

  if (t === 'listo' || t === 'termine' || t === 'terminé') {
    const outcome = await deps.relay.listo(job)
    if (outcome === 'no_photos') return say(MSG.listoNoPhotos)
    if (outcome === 'not_open') return say(MSG.listoNotOpen)
    await sendList(deps, to, MSG.listoDone(client), ratingSections())
    await deps.db.saveProSession(to, pro.id, P.ratingCliente, { job_id: job.jobId, client_name: client })
    return
  }
  if (ON_WAY.test(t) || ARRIVED.test(t)) {
    const step: ProgressStep = ON_WAY.test(t) ? 'en_camino' : 'llego'
    const outcome = await deps.relay.progress(job, step)
    if (outcome === 'not_open') return say(MSG.listoNotOpen)
    if (outcome === 'already') return say(MSG.progressAlready)
    return say(step === 'en_camino' ? MSG.onWayOk(client) : MSG.arrivedOk(client))
  }
  if (LATE.test(t)) {
    const outcome = await deps.relay.late(job, m.text)
    if (outcome === 'ok') {
      const fresh = await deps.db.openJob(pro.id)
      return say(MSG.lateOk(formatHour(fresh?.scheduledAt ?? job.scheduledAt), client))
    }
    if (outcome === 'overlap') return say(MSG.lateOverlap)
    if (outcome === 'not_open') return say(MSG.listoNotOpen)
    return say(MSG.lateInvalid)
  }

  const r = await deps.relay.fromPro(job, m)
  if (r.kind === 'photo') return say(MSG.photoSaved(r.count))
  if (r.kind === 'blocked') return say(MSG.blocked)
  if (r.kind === 'unsupported') return say(MSG.unsupported)
}

async function onClosing(m: Incoming, deps: ProBotDeps, pro: ProInfo, session: ProSession) {
  const to = m.from
  const say = (body: string) => deps.wa.text(to, body)
  const jobId = String(session.context.job_id ?? '')
  const client = String(session.context.client_name ?? 'la clienta')
  const t = normalize(m.text)

  if (t === 'ayuda') {
    if (deps.alertTeam) await deps.alertTeam(`Ayuda (pro): ${pro.displayName} · cerrando job ${jobId}`)
    return say(MSG.helpRequested)
  }
  if (!jobId) {
    await deps.db.saveProSession(to, pro.id, P.idle, {})
    return handleProMessage(m, deps)
  }
  if (session.state === P.ratingCliente) {
    const score = parseRating(m.replyId, m.text)
    if (!score) return sendList(deps, to, MSG.rateAgain(client), ratingSections())
    await deps.db.rateClient(jobId, score)
    await deps.db.saveProSession(to, pro.id, P.pago, session.context)
    return sendButtons(deps, to, MSG.askPayment(client), [PAY.pago, PAY.tardo, PAY.noPago])
  }
  const status = paymentFrom(m.replyId, t)
  if (!status) return sendButtons(deps, to, MSG.askPayment(client), [PAY.pago, PAY.tardo, PAY.noPago])
  await deps.db.recordPayment(jobId, status)
  await deps.db.saveProSession(to, pro.id, P.idle, {})
  return say(MSG.thanks)
}

function paymentFrom(replyId: string | null, t: string): PaymentStatus | null {
  if (replyId === PAY.pago.id || t === 'si' || t === 'sí' || t === 'pago' || t === 'pagó') return 'pago'
  if (replyId === PAY.tardo.id || t === 'tardo' || t === 'tardó') return 'tardo'
  if (replyId === PAY.noPago.id || t === 'no' || t === 'no pago' || t === 'no pagó') return 'no_pago'
  return null
}

async function sendList(deps: ProBotDeps, to: string, body: string, sections: ListSection[]) {
  if (deps.wa.list) return deps.wa.list(to, body, MSG.rateLabel, sections)
  return deps.wa.text(to, `${body}\nResponde con un número del 1 al 5.`)
}

async function sendButtons(deps: ProBotDeps, to: string, body: string, buttons: { id: string; title: string }[]) {
  if (deps.wa.buttons) return deps.wa.buttons(to, body, buttons)
  return deps.wa.text(to, `${body} (${buttons.map((b) => b.title).join(' / ')})`)
}

function firstName(s: string): string {
  return s.trim().split(/\s+/)[0] || s
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}
