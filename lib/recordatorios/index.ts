// Production wiring of the reminders: Supabase + the two WhatsApp lines. Called from /api/dispatch/tick.

import { sendList, sendMessage, sendTemplate } from '../whatsapp'
import { env } from '../env'
import { supabaseReminderDb } from './db'
import { Reminders, type ReminderDeps } from './reminders'

export { Reminders, COPY as REMINDER_COPY } from './reminders'
export type { ReminderDeps, ReminderSummary, ReminderOutbox } from './reminders'
export type { ReminderDb, DueReminder, ReminderKind } from './db'

export function productionReminderDeps(): ReminderDeps {
  const lang = env.templateLang()
  const cita = env.templateRecordatorioCita()
  const rating = env.templateRecordatorioRating()
  return {
    db: supabaseReminderDb,
    pros: {
      text: (to, body) => sendMessage(to, body, 'pros'),
      template: (to, name, l, params, payloads) => sendTemplate(to, name, l, params, payloads, 'pros'),
    },
    clientes: {
      text: (to, body) => sendMessage(to, body, 'clientes'),
      list: (to, body, label, sections) => sendList(to, body, label, sections, 'clientes'),
      template: (to, name, l, params, payloads) => sendTemplate(to, name, l, params, payloads, 'clientes'),
    },
    now: () => new Date(),
    templates: {
      cita: cita ? { name: cita, lang } : undefined,
      rating: rating ? { name: rating, lang } : undefined,
    },
  }
}

let instance: Reminders | null = null

export function reminders(): Reminders {
  if (!instance) instance = new Reminders(productionReminderDeps())
  return instance
}
