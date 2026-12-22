// What a registered pro can do on the pros line after her registration (hito 4): answer an offer with sí/no and
// declare availability blocks from the chat. Registration itself stays in app/api/webhook/route.ts.

import type { Incoming } from '../whatsapp'
import { addDays, dateInTz, formatDayLong, formatHour, localToIso } from '../clientes/format'
import { parseAvailability, type Range } from './availability'

export type ProInfo = { id: string; phone: string; displayName: string; status: string }
export type Block = { startsAt: string; endsAt: string }

export interface ProDb {
  proByWa(waId: string): Promise<ProInfo | null>
  /** Declares a block, merged with whatever it overlaps (SQL set_availability). Returns the resulting block. */
  setAvailability(proId: string, startsAt: string, endsAt: string): Promise<Block>
  clearAvailability(proId: string, date: string): Promise<number>
  /** Her blocks that end after `fromIso`, soonest first. */
  availability(proId: string, fromIso: string): Promise<Block[]>
}

export interface ProBotDeps {
  db: ProDb
  wa: { text(to: string, body: string): Promise<void> }
  now(): Date
  /** The dispatcher's answer path: true when the text resolved a pending offer. */
  offerReply?(pro: { id: string; phone: string }, text: string): Promise<boolean>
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
  set: (day: string, ranges: Range[]) => `Anotado: ${day} ${ranges.map((r) => `${hour(r.start)} – ${hour(r.end)}`).join(' y ')}.`,
  cleared: (day: string) => `Listo: sin disponibilidad ${day}.`,
  nothingToClear: (day: string) => `No tenías disponibilidad declarada ${day}.`,
  invalidHours: 'No entendí las horas. Escribe, por ejemplo: *disponible mañana 9 a 1* o *disponible hoy de 2 a 6*.',
  invalidDay: 'No entendí el día. Escribe, por ejemplo: *no disponible mañana* o *no disponible lunes*.',
  show: (lines: string[]) => (lines.length ? `Tu disponibilidad:\n${lines.join('\n')}` : 'No tienes disponibilidad declarada. Escribe, por ejemplo: *disponible mañana 9 a 1*.'),
}

function hour(hhmm: string): string {
  return formatHour(localToIso('2026-01-01', hhmm))
}

/**
 * True when the sender is a registered pro and the message was handled here. False → not a pro (the webhook
 * continues with the registration flow).
 */
export async function handleProMessage(m: Incoming, deps: ProBotDeps): Promise<boolean> {
  const pro = await deps.db.proByWa(m.from)
  if (!pro) return false
  const to = m.from
  const text = m.text.trim()
  if (!text) return true

  if (deps.offerReply && (await deps.offerReply({ id: pro.id, phone: pro.phone }, text))) return true

  const today = dateInTz(deps.now())
  const cmd = parseAvailability(text, today)
  const verified = pro.status === 'verificada'

  if (!cmd || cmd.kind === 'help') {
    await deps.wa.text(to, MSG.help(verified))
    return true
  }
  if (cmd.kind === 'invalid') {
    await deps.wa.text(to, cmd.reason === 'day' ? MSG.invalidDay : MSG.invalidHours)
    return true
  }
  if (cmd.kind === 'show') {
    const blocks = await deps.db.availability(pro.id, deps.now().toISOString())
    const limit = addDays(today, DAYS_SHOWN)
    const lines = blocks
      .filter((b) => dateInTz(new Date(b.startsAt)) < limit)
      .map((b) => `${capitalize(formatDayLong(dateInTz(new Date(b.startsAt)), today))}: ${formatHour(b.startsAt)} – ${formatHour(b.endsAt)}`)
    await deps.wa.text(to, MSG.show(lines))
    return true
  }
  if (cmd.kind === 'clear') {
    const n = await deps.db.clearAvailability(pro.id, cmd.date)
    const day = formatDayLong(cmd.date, today)
    await deps.wa.text(to, n > 0 ? MSG.cleared(day) : MSG.nothingToClear(day))
    return true
  }
  // set
  for (const r of cmd.ranges) {
    await deps.db.setAvailability(pro.id, localToIso(cmd.date, r.start), localToIso(cmd.date, r.end))
  }
  await deps.wa.text(to, MSG.set(formatDayLong(cmd.date, today), cmd.ranges))
  return true
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}
