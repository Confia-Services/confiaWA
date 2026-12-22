// What the dispatcher reads and writes in Supabase (SQL helpers of 0022), behind an interface for the tests.

import { supabase } from '../supabase'

export type PendingRequest = {
  id: string
  status: string
  createdAt: string
  clientId: string
  clientWa: string | null
  clientName: string
  serviceId: string
  serviceSlug: string
  serviceName: string
  price: number | null
  durationMin: number
  zoneId: string
  zoneName: string
  zoneSlug: string
  addressLine: string | null
  notes: string | null
  requestedAt: string
  preferredProId: string | null
  preferredProName: string | null
  dispatchStartedAt: string | null
  updateSentAt: string | null
  altSentAt: string | null
  paused: boolean
  offersSent: number
  offerPending: boolean
}

export type NewOffer = { offerId: string; proId: string; proPhone: string; proName: string; rank: number; expiresAt: string }

export type ReplyOutcome = 'none' | 'invalida' | 'no' | 'overlap' | 'request_closed' | 'job'
export type ProReply = { outcome: ReplyOutcome; offerId: string | null; requestId: string | null; jobId: string | null }

/** The appointment as both sides see it (SQL job_card). */
export type JobCard = {
  jobId: string
  status: string
  scheduledAt: string
  durationMin: number
  requestId: string
  serviceName: string
  price: number | null
  notes: string | null
  proId: string
  proPhone: string
  proName: string
  proPhotoUrl: string | null
  proRating: number | null
  proRatingCount: number
  proJobsClosed: number
  clientId: string
  clientWa: string | null
  clientName: string
  addressLine: string | null
  zoneName: string
  /** Closing (hito 5): photos the pro sent, when she said listo, when it closed, guarantee and who has rated. */
  photos: number
  completedAt: string | null
  closedAt: string | null
  guaranteeUntil: string | null
  ratedByClient: boolean
  ratedByPro: boolean
  /** Hito 7: when the pro said en camino / llegué (null until she does). */
  onWayAt: string | null
  arrivedAt: string | null
}

export interface DispatchDb {
  settings(): Promise<Record<string, unknown>>
  /** Marks offers past their TTL as sin_respuesta (the DB cron does it too; this makes the tick self-sufficient). */
  expireOffers(): Promise<void>
  pending(requestId?: string): Promise<PendingRequest[]>
  nextOffer(requestId: string): Promise<NewOffer | null>
  /** Other bookable starts for the same zone + service, closest to the requested time first (ISO). */
  alternatives(requestId: string): Promise<string[]>
  markUpdateSent(requestId: string): Promise<void>
  markAltSent(requestId: string): Promise<void>
  setPaused(requestId: string, paused: boolean): Promise<void>
  dropPreferredPro(requestId: string): Promise<void>
  /** New start; the dispatch clock and the timed messages start over. */
  reschedule(requestId: string, requestedAt: string): Promise<void>
  closeWithoutOffer(requestId: string): Promise<void>
  proReply(proId: string, text: string): Promise<ProReply>
  jobCard(jobId: string): Promise<JobCard | null>
  /** Moves the client's conversation (bot_sessions, line clientes) to a state the client bot understands. */
  setClientSession(waId: string, clientId: string, state: string, context: Record<string, unknown>): Promise<void>
}

// ---------------------------------------------------------------------------
// Supabase implementation
// ---------------------------------------------------------------------------

function fail(where: string, error: unknown): never {
  console.error(`[despacho/db] ${where}:`, error)
  throw new Error(`${where} failed`)
}

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null
  const n = Number(v)
  return isNaN(n) ? null : n
}

type PendingRow = {
  request_id: string; status: string; created_at: string
  client_id: string; client_wa: string | null; client_name: string
  service_id: string; service_slug: string; service_name: string; price: string | number | null; duration_min: number
  zone_id: string; zone_name: string; zone_slug: string; address_line: string | null; notes: string | null
  requested_at: string
  preferred_pro_id: string | null; preferred_pro_name: string | null
  dispatch_started_at: string | null; update_sent_at: string | null; alt_sent_at: string | null; paused: boolean
  offers_sent: number; offer_pending: boolean
}

function toPending(r: PendingRow): PendingRequest {
  return {
    id: r.request_id, status: r.status, createdAt: r.created_at,
    clientId: r.client_id, clientWa: r.client_wa, clientName: r.client_name,
    serviceId: r.service_id, serviceSlug: r.service_slug, serviceName: r.service_name, price: num(r.price), durationMin: r.duration_min,
    zoneId: r.zone_id, zoneName: r.zone_name, zoneSlug: r.zone_slug, addressLine: r.address_line, notes: r.notes,
    requestedAt: r.requested_at,
    preferredProId: r.preferred_pro_id, preferredProName: r.preferred_pro_name,
    dispatchStartedAt: r.dispatch_started_at, updateSentAt: r.update_sent_at, altSentAt: r.alt_sent_at, paused: r.paused,
    offersSent: r.offers_sent, offerPending: r.offer_pending,
  }
}

type JobCardRow = {
  job_id: string; status: string; scheduled_at: string; duration_min: number
  request_id: string; service_name: string; price: string | number | null; notes: string | null
  pro_id: string; pro_phone: string; pro_name: string; pro_photo_url: string | null; pro_rating: string | number | null
  pro_rating_count: number | string; pro_jobs_closed: number | string
  client_id: string; client_wa: string | null; client_name: string; address_line: string | null; zone_name: string
  photos?: number; completed_at: string | null; closed_at: string | null; guarantee_until: string | null; rated_by_client?: boolean; rated_by_pro?: boolean
  on_way_at?: string | null; arrived_at?: string | null
}

export function toJobCard(r: JobCardRow): JobCard {
  return {
    jobId: r.job_id, status: r.status, scheduledAt: r.scheduled_at, durationMin: r.duration_min,
    requestId: r.request_id, serviceName: r.service_name, price: num(r.price), notes: r.notes,
    proId: r.pro_id, proPhone: r.pro_phone, proName: r.pro_name, proPhotoUrl: r.pro_photo_url, proRating: num(r.pro_rating),
    proRatingCount: Number(r.pro_rating_count ?? 0), proJobsClosed: Number(r.pro_jobs_closed ?? 0),
    clientId: r.client_id, clientWa: r.client_wa, clientName: r.client_name, addressLine: r.address_line, zoneName: r.zone_name,
    photos: Number(r.photos ?? 0), completedAt: r.completed_at, closedAt: r.closed_at, guaranteeUntil: r.guarantee_until,
    ratedByClient: !!r.rated_by_client, ratedByPro: !!r.rated_by_pro,
    onWayAt: r.on_way_at ?? null, arrivedAt: r.arrived_at ?? null,
  }
}

/**
 * One card: by job id; the client's open appointment; the pro's open appointment; or, with `closed`, the client's most
 * recent job still under guarantee (what `cuenta` and `problema` act on).
 */
export async function fetchJobCard(args: { jobId?: string; clientId?: string; proId?: string; closed?: boolean }): Promise<JobCard | null> {
  const { data, error } = await supabase().rpc('job_card', {
    p_job: args.jobId ?? null, p_client: args.clientId ?? null, p_pro: args.proId ?? null, p_closed: args.closed ?? false,
  })
  if (error) fail('jobCard', error)
  const row = (data as JobCardRow[] | null)?.[0]
  return row ? toJobCard(row) : null
}

async function patchRequest(where: string, requestId: string, patch: Record<string, unknown>): Promise<void> {
  const { error } = await supabase().from('requests').update(patch).eq('id', requestId)
  if (error) fail(where, error)
}

export const supabaseDispatchDb: DispatchDb = {
  async settings() {
    const { data, error } = await supabase().from('settings').select('key, value')
    if (error) fail('settings', error)
    return Object.fromEntries((data ?? []).map((r: { key: string; value: unknown }) => [r.key, r.value]))
  },

  async expireOffers() {
    const { error } = await supabase().rpc('cron_expire_offers')
    if (error) fail('expireOffers', error)
  },

  async pending(requestId) {
    const { data, error } = await supabase().rpc('dispatch_pending', { p_request: requestId ?? null })
    if (error) fail('pending', error)
    return ((data ?? []) as PendingRow[]).map(toPending)
  },

  async nextOffer(requestId) {
    const { data, error } = await supabase().rpc('dispatch_next_offer', { p_request: requestId })
    if (error) fail('nextOffer', error)
    const r = (data as { offer_id: string; pro_id: string; pro_phone: string; pro_name: string; rank: number; expires_at: string }[] | null)?.[0]
    return r ? { offerId: r.offer_id, proId: r.pro_id, proPhone: r.pro_phone, proName: r.pro_name, rank: r.rank, expiresAt: r.expires_at } : null
  },

  async alternatives(requestId) {
    const { data, error } = await supabase().rpc('alternative_slots', { p_request: requestId })
    if (error) fail('alternatives', error)
    return ((data ?? []) as { starts_at: string }[]).map((r) => new Date(r.starts_at).toISOString())
  },

  markUpdateSent: (id) => patchRequest('markUpdateSent', id, { dispatch_update_sent_at: new Date().toISOString() }),
  markAltSent: (id) => patchRequest('markAltSent', id, { dispatch_alt_sent_at: new Date().toISOString() }),
  setPaused: (id, paused) => patchRequest('setPaused', id, { dispatch_paused: paused }),
  dropPreferredPro: (id) => patchRequest('dropPreferredPro', id, { preferred_pro_id: null }),
  reschedule: (id, requestedAt) =>
    patchRequest('reschedule', id, {
      requested_at: requestedAt, preferred_pro_id: null, status: 'abierta',
      dispatch_started_at: null, dispatch_update_sent_at: null, dispatch_alt_sent_at: null, dispatch_paused: false,
    }),
  closeWithoutOffer: (id) => patchRequest('closeWithoutOffer', id, { status: 'sin_oferta', dispatch_paused: false }),

  async proReply(proId, text) {
    const { data, error } = await supabase().rpc('pro_offer_reply', { p_pro: proId, p_raw: text })
    if (error) fail('proReply', error)
    const r = (data as { outcome: ReplyOutcome; offer_id: string | null; request_id: string | null; job_id: string | null }[] | null)?.[0]
    return r ? { outcome: r.outcome, offerId: r.offer_id, requestId: r.request_id, jobId: r.job_id } : { outcome: 'none', offerId: null, requestId: null, jobId: null }
  },

  jobCard: (jobId) => fetchJobCard({ jobId }),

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
