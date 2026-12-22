// Wires the pro bot (offers + availability) to WhatsApp, Supabase and the dispatcher.

import { sendButtons, sendList, sendMessage, singleNumber, type Incoming } from '../whatsapp'
import { ROLE_MSG } from '../roles'
import { env } from '../env'
import { dispatcher } from '../despacho'
import { relay } from '../relay'
import { supabaseProDb } from './db'
import { handleProMessage, type ProBotDeps } from './bot'

export { handleProMessage, P } from './bot'
export type { ProBotDeps, ProDb } from './bot'
export { parseAvailability } from './availability'

export function productionProDeps(): ProBotDeps {
  const team = env.teamAlertPhone()
  return {
    db: supabaseProDb,
    wa: {
      text: (to, body) => sendMessage(to, body, 'pros'),
      buttons: (to, body, buttons) => sendButtons(to, body, buttons, 'pros'),
      list: (to, body, label, sections) => sendList(to, body, label, sections, 'pros'),
    },
    now: () => new Date(),
    offerReply: (pro, text) => dispatcher().onProReply(pro, text),
    relay: relay(),
    alertTeam: team ? (text) => sendMessage(team, text, 'pros') : undefined,
    roleHint: singleNumber() ? ROLE_MSG.hintToClient : undefined,
  }
}

/** True when the sender is a registered pro (message handled); false → registration flow. */
export function proBot(m: Incoming): Promise<boolean> {
  return handleProMessage(m, productionProDeps())
}

/** Whether this number belongs to a registered pro (any status). */
export async function isRegisteredPro(waId: string): Promise<boolean> {
  return (await supabaseProDb.proByWa(waId)) !== null
}
