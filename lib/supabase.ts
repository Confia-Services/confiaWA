import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { env } from './env'
import type { Line } from './whatsapp'

let client: SupabaseClient | null = null

/** Service-role client, created lazily so importing this module never needs env vars. */
export function supabase(): SupabaseClient {
  if (!client) {
    client = createClient(env.supabaseUrl(), env.supabaseServiceRoleKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  }
  return client
}

const CHANNEL = 'whatsapp'

// ---------------------------------------------------------------------------
// Conversation state (bot_sessions)
// ---------------------------------------------------------------------------

export type Step =
  | 'MENU' | 'PROFESSION' | 'SPECIALTY' | 'PRICE' | 'NAME' | 'ZONE' | 'CEDULA' | 'CONFIRM'
  | 'EDIT_NAME' | 'EDIT_SERVICE' | 'EDIT_SPECIALTY' | 'EDIT_PRICE' | 'EDIT_ZONE' | 'EDIT_CEDULA' | 'DONE'

/** One option of a numbered menu, as stored in the session context when the menu is shown. */
export type MenuOption = { id: string; slug: string; name: string }

export interface Conversation {
  phone: string
  step: Step
  service: string | null      // category display name
  categoryId: string | null
  specialty: string | null
  rate: string | null
  name: string | null
  zone: string | null         // zone display name
  zoneId: string | null
  cedula: string | null
  /** Options of the menu shown in the current step, so "2" means the same thing the user saw. */
  menu: MenuOption[]
}

export type ConvFields = Partial<{
  service: string | null
  category_id: string | null
  specialty: string | null
  rate: string | null
  name: string | null
  zone: string | null
  zone_id: string | null
  cedula: string | null
  menu: MenuOption[]
}>

function rowToConv(row: Record<string, unknown>): Conversation {
  const ctx = (row.context ?? {}) as Record<string, unknown>
  const str = (k: string) => (typeof ctx[k] === 'string' ? (ctx[k] as string) : null)
  return {
    phone: row.external_id as string,
    step: row.state as Step,
    service: str('service'),
    categoryId: str('category_id'),
    specialty: str('specialty'),
    rate: str('rate'),
    name: str('name'),
    zone: str('zone'),
    zoneId: str('zone_id'),
    cedula: str('cedula'),
    menu: Array.isArray(ctx.menu) ? (ctx.menu as MenuOption[]) : [],
  }
}

function sessionKey(line: Line, phone: string) {
  return { channel: CHANNEL, line, external_id: phone }
}

export async function getConversation(line: Line, phone: string): Promise<Conversation | null> {
  const { data: row, error } = await supabase()
    .from('bot_sessions')
    .select('*')
    .match(sessionKey(line, phone))
    .maybeSingle()
  if (error) console.error('getConversation error:', error)
  return row ? rowToConv(row as Record<string, unknown>) : null
}

export async function createConversation(
  line: Line,
  phone: string,
  step: Step = 'MENU',
  partyType: 'pro' | 'cliente' | 'desconocido' = line === 'pros' ? 'pro' : 'cliente',
): Promise<Conversation> {
  const { data: row, error } = await supabase()
    .from('bot_sessions')
    .insert({ ...sessionKey(line, phone), party_type: partyType, state: step, context: {} })
    .select()
    .single()
  if (error) throw error
  return rowToConv(row as Record<string, unknown>)
}

/** Drops a registration conversation, e.g. when the sender turns out to be a client (single-number mode). */
export async function deleteConversation(line: Line, phone: string) {
  const { error } = await supabase().from('bot_sessions').delete().match(sessionKey(line, phone))
  if (error) console.error('deleteConversation error:', error)
}

export async function updateConversation(line: Line, phone: string, step: Step, fields?: ConvFields) {
  const patch: Record<string, unknown> = { state: step, updated_at: new Date().toISOString() }

  if (fields !== undefined) {
    const { data: current } = await supabase()
      .from('bot_sessions')
      .select('context')
      .match(sessionKey(line, phone))
      .maybeSingle()
    patch.context = { ...((current?.context as object) ?? {}), ...fields }
  }

  const { error } = await supabase().from('bot_sessions').update(patch).match(sessionKey(line, phone))
  if (error) console.error('updateConversation error:', error)
}

// ---------------------------------------------------------------------------
// Configuration menus (categories and zones are data, not code — CLAUDE.md §4)
// ---------------------------------------------------------------------------

/** Categories a pro can register for: active and not under legal review. */
export async function getActiveCategories(): Promise<MenuOption[]> {
  const { data, error } = await supabase()
    .from('categories')
    .select('id, slug, name')
    .eq('active', true)
    .eq('legal_hold', false)
    .order('name')
  if (error) {
    console.error('getActiveCategories error:', error)
    return []
  }
  return (data ?? []) as MenuOption[]
}

/** Zones currently open. */
export async function getActiveZones(): Promise<MenuOption[]> {
  const { data, error } = await supabase()
    .from('zones')
    .select('id, name')
    .eq('active', true)
    .order('name')
  if (error) {
    console.error('getActiveZones error:', error)
    return []
  }
  return ((data ?? []) as { id: string; name: string }[]).map((z) => ({ ...z, slug: z.name }))
}

// ---------------------------------------------------------------------------
// Raw webhook events (channel_events): idempotency and audit
// ---------------------------------------------------------------------------

/**
 * Records an incoming message. Returns false when the same message id was already recorded,
 * which is how Meta's webhook retries are deduplicated. On a storage error it returns true so
 * a database hiccup never silently drops a message (the error is logged).
 */
export async function recordEvent(messageId: string, line: Line, senderId: string, payload: unknown): Promise<boolean> {
  const { data, error } = await supabase()
    .from('channel_events')
    .upsert(
      { external_message_id: messageId, channel: CHANNEL, line, sender_id: senderId, payload },
      { onConflict: 'external_message_id', ignoreDuplicates: true },
    )
    .select('external_message_id')
  if (error) {
    console.error('recordEvent error:', error)
    return true
  }
  return (data?.length ?? 0) > 0
}

export async function markEventProcessed(messageId: string) {
  const { error } = await supabase()
    .from('channel_events')
    .update({ processed_at: new Date().toISOString() })
    .eq('external_message_id', messageId)
  if (error) console.error('markEventProcessed error:', error)
}

// ---------------------------------------------------------------------------
// Pro registration
// ---------------------------------------------------------------------------

export type RegistrationFailure = 'phone_taken' | 'cedula_taken' | 'zone' | 'category' | 'db'

export class RegistrationError extends Error {
  constructor(public readonly reason: RegistrationFailure, cause?: unknown) {
    super(`registration failed: ${reason}`)
    this.name = 'RegistrationError'
    if (cause) console.error(`insertPro (${reason}):`, cause)
  }
}

/** pros.phone is E.164 with "+"; Meta sends the number without it. */
export function toE164(phone: string): string {
  return phone.startsWith('+') ? phone : `+${phone}`
}

export async function findProIdByPhone(phone: string): Promise<string | null> {
  const { data, error } = await supabase()
    .from('pros')
    .select('id')
    .eq('phone', toE164(phone))
    .is('deleted_at', null)
    .maybeSingle()
  if (error) console.error('findProIdByPhone error:', error)
  return (data as { id: string } | null)?.id ?? null
}

export async function cedulaTaken(cedula: string, exceptPhone?: string): Promise<boolean> {
  let q = supabase().from('pros').select('id').eq('cedula', cedula)
  if (exceptPhone) q = q.neq('phone', toE164(exceptPhone))
  const { data, error } = await q.limit(1)
  if (error) console.error('cedulaTaken error:', error)
  return (data?.length ?? 0) > 0
}

/** Creates the pro and her first category. Throws RegistrationError; never fails silently. */
export async function insertPro(conv: Conversation): Promise<string> {
  if (!conv.zoneId) throw new RegistrationError('zone', `no zone_id in context (zone=${conv.zone})`)
  if (!conv.categoryId) throw new RegistrationError('category', `no category_id in context (service=${conv.service})`)
  if (await findProIdByPhone(conv.phone)) throw new RegistrationError('phone_taken')
  if (conv.cedula && (await cedulaTaken(conv.cedula))) throw new RegistrationError('cedula_taken')

  const { data: pro, error: proError } = await supabase()
    .from('pros')
    .insert({
      phone: toE164(conv.phone),
      display_name: conv.name,
      zone_id: conv.zoneId,
      cedula: conv.cedula,
    })
    .select('id')
    .single()

  if (proError || !pro) {
    // 23505 = unique_violation (race with a concurrent insert)
    if (proError?.code === '23505') {
      throw new RegistrationError(proError.message.includes('cedula') ? 'cedula_taken' : 'phone_taken', proError)
    }
    throw new RegistrationError('db', proError)
  }

  const proId = (pro as { id: string }).id
  const rate = conv.rate ? parseFloat(conv.rate) : null

  const { error: catError } = await supabase().from('pro_categories').insert({
    pro_id: proId,
    category_id: conv.categoryId,
    status: 'pendiente',
    rate: rate !== null && !isNaN(rate) ? rate : null,
    specialty: conv.specialty === 'ninguna' ? null : conv.specialty,
  })
  if (catError) throw new RegistrationError('db', catError)

  return proId
}
