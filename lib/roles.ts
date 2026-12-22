// Single-number mode (0026): both audiences write to the same WhatsApp number, so the webhook asks each new phone
// which side it is on and remembers it. Pure helpers here; the Supabase implementation at the bottom.

import type { Button } from './whatsapp'
import { normalize } from './clientes/format'
import { supabase } from './supabase'

export type Role = 'pro' | 'cliente'

export interface RoleDb {
  get(waId: string): Promise<Role | null>
  set(waId: string, role: Role): Promise<void>
}

export const ROLE_BTN: Record<Role, Button> = {
  pro: { id: 'role:pro', title: 'Soy profesional' },
  cliente: { id: 'role:cliente', title: 'Quiero un servicio' },
}

export const ROLE_MSG = {
  ask: '¡Hola! Soy Confía: ponemos en contacto a profesionales de belleza verificadas con clientas que las reciben en casa. ¿Qué eres?',
  nowClient: 'Listo, desde ahora te atendemos como clienta. Si también eres profesional, vuelve a tu chat de pro con *modo profesional*.',
  nowPro: 'Listo, desde ahora te atendemos como profesional. Para pedir un servicio como clienta escribe *modo cliente*.',
  hintToClient: 'Si también quieres pedir un servicio como clienta, escribe *modo cliente*.',
}

const PRO_WORDS = new Set(['1', 'pro', 'profesional', 'soy profesional', 'soy pro', 'registrarme', 'registrarme como profesional'])
const CLIENT_WORDS = new Set(['2', 'cliente', 'clienta', 'servicio', 'quiero un servicio', 'soy cliente', 'soy clienta', 'solicitar un servicio'])

/** The answer to the role question: a button, or a few words / the old 1-2 menu typed by hand. */
export function parseRoleChoice(m: { text: string; replyId: string | null }): Role | null {
  if (m.replyId === ROLE_BTN.pro.id) return 'pro'
  if (m.replyId === ROLE_BTN.cliente.id) return 'cliente'
  const t = normalize(m.text ?? '')
  if (PRO_WORDS.has(t)) return 'pro'
  if (CLIENT_WORDS.has(t)) return 'cliente'
  return null
}

/** "modo cliente" / "modo profesional" (also "cambiar a …"): a phone that is both sides moves between its two chats. */
export function parseRoleSwitch(text: string): Role | null {
  const m = normalize(text ?? '').match(/^(?:modo|cambiar a|cambiar)\s+(cliente|clienta|profesional|pro)$/)
  if (!m) return null
  return m[1] === 'pro' || m[1] === 'profesional' ? 'pro' : 'cliente'
}

export type Route = Role | 'ask'

/**
 * Which bot answers this message on the shared number. Offer buttons always belong to the pro side; otherwise the
 * remembered role; otherwise whichever side the phone is already registered on; otherwise ask.
 */
export function decideRoute(i: { role: Role | null; isPro: boolean; isClient: boolean; replyId: string | null }): Route {
  if (i.replyId?.startsWith('offer:')) return 'pro'
  if (i.role) return i.role
  if (i.isPro && !i.isClient) return 'pro'
  if (i.isClient && !i.isPro) return 'cliente'
  return 'ask'
}

export const supabaseRoleDb: RoleDb = {
  async get(waId) {
    const { data, error } = await supabase().from('wa_roles').select('role').eq('wa_id', waId).maybeSingle()
    if (error) console.error('wa_roles get error:', error)
    return (data?.role as Role | undefined) ?? null
  },
  async set(waId, role) {
    const { error } = await supabase()
      .from('wa_roles')
      .upsert({ wa_id: waId, role, updated_at: new Date().toISOString() }, { onConflict: 'wa_id' })
    if (error) console.error('wa_roles set error:', error)
  },
}
