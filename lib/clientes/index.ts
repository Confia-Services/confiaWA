// Wires the client bot to WhatsApp and Supabase. The webhook calls `clientBot(message)`.

import { sendButtons, sendList, sendMessage, type Incoming } from '../whatsapp'
import { env } from '../env'
import { supabaseClientDb } from './db'
import { dispatcher } from '../despacho'
import { relay } from '../relay'
import { handleClientMessage, type BotDeps } from './bot'

export { handleClientMessage, parseEntryHint } from './bot'
export type { BotDeps } from './bot'

const LINE = 'clientes'

export function productionDeps(): BotDeps {
  const team = env.teamAlertPhone()
  return {
    db: supabaseClientDb,
    wa: {
      text: (to, body) => sendMessage(to, body, LINE),
      buttons: (to, body, buttons) => sendButtons(to, body, buttons, LINE),
      list: (to, body, label, sections) => sendList(to, body, label, sections, LINE),
    },
    now: () => new Date(),
    catalogBaseUrl: env.catalogBaseUrl(),
    // The team gets its alerts on the pros line: that number is already in their phones.
    alertTeam: team ? (text) => sendMessage(team, text, 'pros') : undefined,
    dispatch: dispatcher(),
    notifyPro: (to, text) => sendMessage(to, text, 'pros'),
    relay: relay(),
  }
}

export function clientBot(m: Incoming): Promise<void> {
  return handleClientMessage(m, productionDeps())
}

/** Whether this number already talks to the client bot: a registered client, or a client session in progress. */
export async function isClient(waId: string): Promise<boolean> {
  if (await supabaseClientDb.getSession(waId)) return true
  return (await supabaseClientDb.findClientByWa(waId)) !== null
}
