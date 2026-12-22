// Data the relay and the closing need (spec §2.10–2.12), behind an interface so the bots run against fakes in tests.

import { supabase } from '../supabase'
import { fetchJobCard, type JobCard } from '../despacho/db'
import type { MediaKind } from '../whatsapp'

export type { JobCard }

export type MessageDirection = 'pro_a_cliente' | 'cliente_a_pro' | 'bot_a_pro' | 'bot_a_cliente'
export type MessageType = 'text' | MediaKind | 'location'
export type BlockReason = 'telefono' | 'llamada'

export type NewMessage = {
  jobId: string
  direction: MessageDirection
  type: MessageType
  body?: string | null
  /** Media id on the receiving line, a storage path, or "lat,lng" for a location. Scrubbed with the body after retention. */
  mediaRef?: string | null
  externalInId?: string | null
  blocked?: BlockReason | null
}

export type ReadyOutcome = 'ok' | 'no_photos' | 'not_open'
export type DelayOutcome = 'ok' | 'overlap' | 'not_open'
export type ProgressStep = 'en_camino' | 'llego'
export type ProgressOutcome = 'ok' | 'already' | 'not_open'

export interface RelayDb {
  /** The pro's open appointment (aceptado / activo), if any. */
  jobForPro(proId: string): Promise<JobCard | null>
  recordMessage(m: NewMessage): Promise<void>
  /** Registers a stored photo of the finished work; returns how many the job has now. */
  addJobPhoto(jobId: string, path: string): Promise<number>
  /** Short-lived URLs the client's line can fetch the photos from (the bucket is private). */
  photoLinks(jobId: string): Promise<string[]>
  markReady(jobId: string): Promise<ReadyOutcome>
  delayJob(jobId: string, atIso: string): Promise<DelayOutcome>
  /** Hito 7: the pro says en camino / llegué; stamps jobs.on_way_at / arrived_at. */
  progress(jobId: string, step: ProgressStep): Promise<ProgressOutcome>
  setClientSession(waId: string, clientId: string, state: string, context: Record<string, unknown>): Promise<void>
}

function fail(where: string, error: unknown): never {
  console.error(`[relay/db] ${where}:`, error)
  throw new Error(`${where} failed`)
}

export const PHOTO_BUCKET = 'job-photos'
const SIGNED_URL_SECONDS = 3600

export const supabaseRelayDb: RelayDb = {
  jobForPro: (proId) => fetchJobCard({ proId }),

  async recordMessage(m) {
    const { error } = await supabase().from('messages').insert({
      job_id: m.jobId, direction: m.direction, type: m.type,
      body: m.body ?? null, media_url: m.mediaRef ?? null, external_in_id: m.externalInId ?? null, blocked_reason: m.blocked ?? null,
    })
    if (error) fail('recordMessage', error)
  },

  async addJobPhoto(jobId, path) {
    const { error } = await supabase().from('job_photos').insert({ job_id: jobId, url: path })
    if (error) fail('addJobPhoto', error)
    const { count, error: e2 } = await supabase().from('job_photos').select('id', { count: 'exact', head: true }).eq('job_id', jobId)
    if (e2) fail('addJobPhoto count', e2)
    return count ?? 1
  },

  async photoLinks(jobId) {
    const { data, error } = await supabase().from('job_photos').select('url').eq('job_id', jobId).order('uploaded_at')
    if (error) fail('photoLinks', error)
    const paths = ((data ?? []) as { url: string }[]).map((r) => r.url)
    if (!paths.length) return []
    const { data: signed, error: e2 } = await supabase().storage.from(PHOTO_BUCKET).createSignedUrls(paths, SIGNED_URL_SECONDS)
    if (e2) fail('photoLinks sign', e2)
    return (signed ?? []).map((s) => s.signedUrl).filter((u): u is string => !!u)
  },

  async markReady(jobId) {
    const { data, error } = await supabase().rpc('pro_mark_ready', { p_job: jobId })
    if (error) fail('markReady', error)
    return data as ReadyOutcome
  },

  async delayJob(jobId, atIso) {
    const { data, error } = await supabase().rpc('pro_delay_job', { p_job: jobId, p_at: atIso })
    if (error) fail('delayJob', error)
    return data as DelayOutcome
  },
  async progress(jobId, step) {
    const { data, error } = await supabase().rpc('pro_job_progress', { p_job: jobId, p_step: step })
    if (error) fail('progress', error)
    return data as ProgressOutcome
  },

  async setClientSession(waId, clientId, state, context) {
    const { error } = await supabase()
      .from('bot_sessions')
      .upsert(
        { channel: 'whatsapp', line: 'clientes', external_id: waId, party_type: 'cliente', party_id: clientId, state, context, updated_at: new Date().toISOString() },
        { onConflict: 'channel,line,external_id' },
      )
    if (error) fail('setClientSession', error)
  },
}
