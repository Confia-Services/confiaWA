// Wires the pro bot (offers + availability) to WhatsApp, Supabase and the dispatcher.

import { sendMessage, type Incoming } from '../whatsapp'
import { dispatcher } from '../despacho'
import { supabaseProDb } from './db'
import { handleProMessage, type ProBotDeps } from './bot'

export { handleProMessage } from './bot'
export type { ProBotDeps, ProDb } from './bot'
export { parseAvailability } from './availability'

export function productionProDeps(): ProBotDeps {
  return {
    db: supabaseProDb,
    wa: { text: (to, body) => sendMessage(to, body, 'pros') },
    now: () => new Date(),
    offerReply: (pro, text) => dispatcher().onProReply(pro, text),
  }
}

/** True when the sender is a registered pro (message handled); false → registration flow. */
export function proBot(m: Incoming): Promise<boolean> {
  return handleProMessage(m, productionProDeps())
}
