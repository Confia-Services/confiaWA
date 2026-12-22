import { supabase } from '../supabase'
import { fetchJobCard } from '../despacho/db'
import type { Block, ProDb, ProInfo, ProSession } from './bot'

function fail(where: string, error: unknown): never {
  console.error(`[pros/db] ${where}:`, error)
  throw new Error(`${where} failed`)
}

type BlockRow = { starts_at: string; ends_at: string }
const toBlock = (r: BlockRow): Block => ({ startsAt: new Date(r.starts_at).toISOString(), endsAt: new Date(r.ends_at).toISOString() })

export const supabaseProDb: ProDb = {
  async proByWa(waId): Promise<ProInfo | null> {
    const phone = waId.startsWith('+') ? waId : `+${waId}`
    const { data, error } = await supabase()
      .from('pros')
      .select('id, phone, display_name, status')
      .eq('phone', phone)
      .is('deleted_at', null)
      .maybeSingle()
    if (error) fail('proByWa', error)
    if (!data) return null
    const p = data as { id: string; phone: string; display_name: string | null; status: string }
    return { id: p.id, phone: p.phone, displayName: p.display_name ?? '', status: p.status }
  },

  async setAvailability(proId, startsAt, endsAt) {
    const { data, error } = await supabase().rpc('set_availability', { p_pro: proId, p_starts: startsAt, p_ends: endsAt })
    if (error) fail('setAvailability', error)
    const row = (Array.isArray(data) ? data[0] : data) as BlockRow
    return toBlock(row)
  },

  async clearAvailability(proId, date) {
    const { data, error } = await supabase().rpc('clear_availability', { p_pro: proId, p_day: date })
    if (error) fail('clearAvailability', error)
    return Number(data ?? 0)
  },

  async availability(proId, fromIso) {
    const { data, error } = await supabase()
      .from('availability_blocks')
      .select('starts_at, ends_at')
      .eq('pro_id', proId)
      .gt('ends_at', fromIso)
      .order('starts_at')
    if (error) fail('availability', error)
    return ((data ?? []) as BlockRow[]).map(toBlock)
  },

  openJob: (proId) => fetchJobCard({ proId }),

  async getProSession(waId): Promise<ProSession | null> {
    const { data, error } = await supabase()
      .from('bot_sessions')
      .select('state, context')
      .match({ channel: 'whatsapp', line: 'pros', external_id: waId })
      .maybeSingle()
    if (error) fail('getSession', error)
    return data ? { state: String((data as { state: string }).state), context: ((data as { context: unknown }).context as Record<string, unknown>) ?? {} } : null
  },

  async saveProSession(waId, proId, state, context) {
    const { error } = await supabase()
      .from('bot_sessions')
      .upsert(
        { channel: 'whatsapp', line: 'pros', external_id: waId, party_type: 'pro', party_id: proId, state, context, updated_at: new Date().toISOString() },
        { onConflict: 'channel,line,external_id' },
      )
    if (error) fail('saveSession', error)
  },

  async rateClient(jobId, score) {
    const { error } = await supabase().from('ratings').upsert({ job_id: jobId, direction: 'pro_a_cliente', score }, { onConflict: 'job_id,direction' })
    if (error) fail('rateClient', error)
  },

  async recordPayment(jobId, status) {
    const { error } = await supabase().from('payment_records').upsert({ job_id: jobId, status, noted_at: new Date().toISOString() }, { onConflict: 'job_id' })
    if (error) fail('recordPayment', error)
  },
}
