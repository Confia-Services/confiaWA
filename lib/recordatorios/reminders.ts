// Reminders (hito 7, spec §6): the appointment reminder to both lines and the rating nudge to the client.
//
// Runs inside the same tick as the dispatcher (every minute). Both messages usually fall outside the 24 h window, so each
// goes as an approved template when one is configured (`recordatorio_cita`, `recordatorio_rating`); without it, as plain
// text / a list, which Meta only delivers inside the window. Confía speaks as a company and only names the pro and the
// client (CLAUDE.md §5b).

import type { ListSection } from '../whatsapp'
import { dateInTz, firstNameOf, formatWhen, publicName } from '../clientes/format'
import { ratingSections } from '../relay/relay'
import type { DueReminder, ReminderDb, ReminderKind } from './db'

export interface ReminderOutbox {
  text(to: string, body: string): Promise<void>
  list?(to: string, body: string, buttonLabel: string, sections: ListSection[]): Promise<void>
  template?(to: string, name: string, lang: string, bodyParams: string[], buttonPayloads: string[]): Promise<void>
}

export type TemplateRef = { name: string; lang: string }

export interface ReminderDeps {
  db: ReminderDb
  pros: ReminderOutbox
  clientes: ReminderOutbox
  now(): Date
  /** Approved templates; absent → plain messages (inside the 24 h window only). */
  templates?: { cita?: TemplateRef; rating?: TemplateRef }
}

export type ReminderSummary = { cita: number; rating: number; errors: number }

export const COPY = {
  // recordatorio_cita · {{1}} with whom · {{2}} when · {{3}} service  (same template on both lines)
  citaToClient: (pro: string, when: string, service: string) =>
    `Recordatorio: ${when} tienes ${service} con ${pro}. Si necesitas cambiar algo, escribe aquí.`,
  citaToPro: (client: string, when: string, service: string, address: string | null) =>
    `Recordatorio: ${when} tienes ${service} con ${client}${address ? ` en ${address}` : ''}. Escribe *cita* para ver los datos; *en camino* y *llegué* cuando toque.`,
  // recordatorio_rating · {{1}} pro
  rating: (pro: string) => `¿Cómo te fue con ${pro}? Califica del 1 al 5. Si no respondes, la cita se cierra igual en unas horas.`,
  rateLabel: 'Calificar',
}

/** "2026-12-23T14:00:00Z" → "mañana 10:00 am" from the point of view of today. */
function when(d: DueReminder, now: Date): string {
  return formatWhen(d.scheduledAt, dateInTz(now))
}

export class Reminders {
  constructor(readonly deps: ReminderDeps) {}

  async tick(): Promise<ReminderSummary> {
    const s: ReminderSummary = { cita: 0, rating: 0, errors: 0 }
    for (const d of await this.deps.db.due()) {
      try {
        if (d.kind === 'cita') await this.cita(d)
        else await this.rating(d)
        await this.deps.db.markSent(d.jobId, d.kind)
        s[d.kind]++
      } catch (err) {
        s.errors++
        console.error(`[recordatorios] ${d.kind} job ${d.jobId}:`, err)
      }
    }
    return s
  }

  private async cita(d: DueReminder) {
    const w = when(d, this.deps.now())
    const pro = firstNameOf(publicName(d.proName))
    const client = firstNameOf(d.clientName)
    if (d.clientWa) await this.send(this.deps.clientes, d.clientWa, 'cita', [pro, w, d.serviceName], COPY.citaToClient(pro, w, d.serviceName))
    await this.send(this.deps.pros, waId(d.proPhone), 'cita', [client, w, d.serviceName], COPY.citaToPro(client, w, d.serviceName, d.addressLine))
  }

  private async rating(d: DueReminder) {
    if (!d.clientWa) return
    const pro = publicName(d.proName)
    const t = this.deps.templates?.rating
    if (t && this.deps.clientes.template) {
      await this.deps.clientes.template(d.clientWa, t.name, t.lang, [pro], [])
      return
    }
    if (this.deps.clientes.list) await this.deps.clientes.list(d.clientWa, COPY.rating(pro), COPY.rateLabel, ratingSections())
    else await this.deps.clientes.text(d.clientWa, COPY.rating(pro))
  }

  private async send(out: ReminderOutbox, to: string, kind: ReminderKind, params: string[], fallback: string) {
    const t = this.deps.templates?.[kind]
    if (t && out.template) await out.template(to, t.name, t.lang, params, [])
    else await out.text(to, fallback)
  }
}

function waId(phone: string): string {
  return phone.replace(/^\+/, '')
}
