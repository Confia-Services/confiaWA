// Production wiring of the dispatcher: Supabase + the two WhatsApp lines.

import { sendButtons, sendImage, sendList, sendMessage, sendTemplate } from '../whatsapp'
import { env } from '../env'
import { supabaseDispatchDb } from './db'
import { Dispatcher, type DispatchDeps } from './dispatcher'

export { Dispatcher, CLIENT_STATE, DISPATCH_IDS } from './dispatcher'
export type { DispatchDeps, ProOutbox, ClientOutbox, TickSummary } from './dispatcher'
export type { JobCard, PendingRequest, DispatchDb } from './db'

export function productionDispatchDeps(): DispatchDeps {
  const team = env.teamAlertPhone()
  const template = env.templateOfertaPro()
  return {
    db: supabaseDispatchDb,
    pros: {
      text: (to, body) => sendMessage(to, body, 'pros'),
      buttons: (to, body, buttons) => sendButtons(to, body, buttons, 'pros'),
      template: (to, name, lang, params, payloads) => sendTemplate(to, name, lang, params, payloads, 'pros'),
    },
    clientes: {
      text: (to, body) => sendMessage(to, body, 'clientes'),
      buttons: (to, body, buttons) => sendButtons(to, body, buttons, 'clientes'),
      list: (to, body, label, sections) => sendList(to, body, label, sections, 'clientes'),
      image: (to, url, caption) => sendImage(to, url, caption, 'clientes'),
    },
    now: () => new Date(),
    offerTemplate: template ? { name: template, lang: env.templateLang() } : undefined,
    catalogBaseUrl: env.catalogBaseUrl(),
    alertTeam: team ? (text) => sendMessage(team, text, 'pros') : undefined,
  }
}

let instance: Dispatcher | null = null

export function dispatcher(): Dispatcher {
  if (!instance) instance = new Dispatcher(productionDispatchDeps())
  return instance
}
