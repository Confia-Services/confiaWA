// Everything the client bot reads or writes in Supabase, behind an interface so the flow can be tested
// without a database. The real implementation uses the service-role client and the SQL helpers of 0020/0021.

import { supabase } from '../supabase'
import { fetchJobCard, type JobCard } from '../despacho/db'

export type { JobCard }

export type Category = { id: string; slug: string; name: string }
export type Service = {
  id: string
  slug: string
  name: string
  categoryId: string
  categoryName: string
  price: number | null
  durationMin: number
  requiresAdvance: boolean
}
export type Zone = { id: string; slug: string; name: string; city: string }
export type Address = { id: string; label: string; line: string; zoneId: string; zoneName: string }
export type ProRef = { id: string; slug: string; displayName: string; zoneId: string }
export type Client = { id: string; firstName: string; consentAt: string | null }
export type OpenRequest = { id: string; requestedAt: string | null; serviceName: string; status: string }
/** Hito 7: what she ordered last time; `pro` only when she rated her 4–5 and the pro is still bookable. */
export type LastOrder = {
  service: Service
  zoneId: string; zoneName: string; zoneSlug: string
  addressId: string | null; addressLine: string | null
  pro: ProRef | null
}

export type SessionContext = Record<string, unknown>
export type Session = { state: string; context: SessionContext }

export type NewRequest = {
  clientId: string
  serviceId: string
  zoneId: string
  addressId: string | null
  requestedAt: string | null
  notes: string | null
  status: 'abierta' | 'sin_oferta'
  preferredProId: string | null
  sourceRef: string | null
  notifyWhenOpen: boolean
}

export interface ClientDb {
  settings(): Promise<Record<string, unknown>>
  findClientByWa(waId: string): Promise<Client | null>
  createClient(waId: string, firstName: string, consentVersion: string): Promise<Client>
  getSession(waId: string): Promise<Session | null>
  saveSession(waId: string, state: string, context: SessionContext, clientId?: string | null): Promise<void>
  menuCategories(): Promise<Category[]>
  servicesOf(categoryId: string): Promise<Service[]>
  findService(slugOrName: string): Promise<Service | null>
  zones(): Promise<Zone[]>
  addresses(clientId: string): Promise<Address[]>
  createAddress(clientId: string, zoneId: string, line: string): Promise<Address>
  offerPros(zoneId: string, serviceId: string): Promise<number>
  catalogEnabled(zoneId: string, serviceId: string): Promise<boolean>
  proBySlug(slug: string): Promise<ProRef | null>
  proOffersService(proId: string, serviceId: string): Promise<boolean>
  /** ISO instants a client can pick for that zone + service + day (optionally one pro only). */
  availableStarts(zoneId: string, serviceId: string, date: string, proId: string | null): Promise<string[]>
  /** Dates (YYYY-MM-DD) with at least one bookable start, from `from` for `days` days. */
  bookableDays(zoneId: string, serviceId: string, from: string, days: number, proId: string | null): Promise<string[]>
  createRequest(r: NewRequest): Promise<string>
  /** Her most recent closed job, for "Lo mismo de la vez pasada" (§2.13). */
  lastOrder(clientId: string): Promise<LastOrder | null>
  openRequest(clientId: string): Promise<OpenRequest | null>
  cancelRequest(requestId: string): Promise<boolean>
  /** The client's next confirmed appointment (aceptado / activo / esperando_cliente), if any. */
  activeJob(clientId: string): Promise<JobCard | null>
  /** §2.11: cancels on the client's behalf. Null when the job was not cancellable any more. */
  cancelJobByClient(jobId: string): Promise<{ late: boolean; proPhone: string; scheduledAt: string } | null>
  // closing (§2.12)
  /** Her most recent job awaiting her rating or closed within the guarantee (what cuenta / problema act on). */
  recentJob(clientId: string): Promise<JobCard | null>
  /** 1–5 for the pro; the database closes the job. */
  ratePro(jobId: string, score: number): Promise<void>
  commentRating(jobId: string, comment: string): Promise<void>
  declareTip(jobId: string, amount: number): Promise<void>
  openDispute(jobId: string, reason: string): Promise<DisputeOutcome>
  payoutAccount(proId: string): Promise<PayoutAccount | null>
}

export type DisputeOutcome = 'ok' | 'expired' | 'already' | 'not_closed'
export type PayoutAccount = { bank: string; accountType: string | null; accountNumber: string; holderName: string }

// ---------------------------------------------------------------------------
// Supabase implementation
// ---------------------------------------------------------------------------

const CHANNEL = 'whatsapp'
const LINE = 'clientes'

function e164(waId: string): string {
  return waId.startsWith('+') ? waId : `+${waId}`
}

type LastOrderRow = {
  job_id: string; closed_at: string | null
  service_id: string; service_slug: string; service_name: string; price: string | number | null; duration_min: number | null; requires_advance_booking: boolean
  category_id: string; category_name: string
  zone_id: string; zone_name: string; zone_slug: string
  address_id: string | null; address_line: string | null
  pro_id: string | null; pro_slug: string | null; pro_name: string | null; pro_score: number | null
}

type ServiceRow = {
  id: string
  slug: string
  name: string
  category_id: string
  reference_price: number | string | null
  duration_min: number | null
  requires_advance_booking: boolean
  categories: { name: string } | { name: string }[] | null
}

function toService(r: ServiceRow): Service {
  const cat = Array.isArray(r.categories) ? r.categories[0] : r.categories
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    categoryId: r.category_id,
    categoryName: cat?.name ?? '',
    price: r.reference_price === null ? null : Number(r.reference_price),
    durationMin: r.duration_min ?? 60,
    requiresAdvance: r.requires_advance_booking,
  }
}

const SERVICE_SELECT = 'id, slug, name, category_id, reference_price, duration_min, requires_advance_booking, categories(name)'

function fail(where: string, error: unknown): never {
  console.error(`[clientes/db] ${where}:`, error)
  throw new Error(`${where} failed`)
}

export const supabaseClientDb: ClientDb = {
  async settings() {
    const { data, error } = await supabase().from('settings').select('key, value')
    if (error) fail('settings', error)
    return Object.fromEntries(((data ?? []) as { key: string; value: unknown }[]).map((r) => [r.key, r.value]))
  },

  async findClientByWa(waId) {
    const { data, error } = await supabase()
      .from('client_identities')
      .select('clients(id, first_name, consent_at, status)')
      .eq('channel', CHANNEL)
      .eq('external_id', waId)
      .maybeSingle()
    if (error) fail('findClientByWa', error)
    const c = (data as { clients: { id: string; first_name: string; consent_at: string | null } | null } | null)?.clients
    return c ? { id: c.id, firstName: c.first_name, consentAt: c.consent_at } : null
  },

  async createClient(waId, firstName, consentVersion) {
    const now = new Date().toISOString()
    const { data, error } = await supabase()
      .from('clients')
      .insert({ phone: e164(waId), first_name: firstName, consent_version: consentVersion, consent_at: now })
      .select('id, first_name, consent_at')
      .single()
    if (error) {
      // 23505: the same number registered concurrently; the identity trigger has run for the winner.
      if (error.code === '23505') {
        const existing = await this.findClientByWa(waId)
        if (existing) return existing
      }
      fail('createClient', error)
    }
    const c = data as { id: string; first_name: string; consent_at: string }
    return { id: c.id, firstName: c.first_name, consentAt: c.consent_at }
  },

  async getSession(waId) {
    const { data, error } = await supabase()
      .from('bot_sessions')
      .select('state, context')
      .match({ channel: CHANNEL, line: LINE, external_id: waId })
      .maybeSingle()
    if (error) fail('getSession', error)
    return data ? { state: data.state as string, context: (data.context ?? {}) as SessionContext } : null
  },

  async saveSession(waId, state, context, clientId) {
    const row: Record<string, unknown> = {
      channel: CHANNEL,
      line: LINE,
      external_id: waId,
      party_type: 'cliente',
      state,
      context,
      updated_at: new Date().toISOString(),
    }
    if (clientId !== undefined) row.party_id = clientId
    const { error } = await supabase().from('bot_sessions').upsert(row, { onConflict: 'channel,line,external_id' })
    if (error) fail('saveSession', error)
  },

  async menuCategories() {
    const { data, error } = await supabase().rpc('menu_categories')
    if (error) fail('menuCategories', error)
    return (data ?? []) as Category[]
  },

  async servicesOf(categoryId) {
    const { data, error } = await supabase()
      .from('services')
      .select(SERVICE_SELECT)
      .eq('category_id', categoryId)
      .eq('active', true)
      .order('name')
    if (error) fail('servicesOf', error)
    return ((data ?? []) as unknown as ServiceRow[]).map(toService)
  },

  async findService(slugOrName) {
    const { data, error } = await supabase()
      .from('services')
      .select(SERVICE_SELECT)
      .eq('active', true)
      .or(`slug.eq.${slugOrName.replace(/[^a-z0-9_-]/gi, '')},name.ilike.${slugOrName.replace(/[%,()]/g, '')}`)
      .limit(1)
    if (error) fail('findService', error)
    const rows = (data ?? []) as unknown as ServiceRow[]
    return rows.length ? toService(rows[0]) : null
  },

  async zones() {
    const { data, error } = await supabase().from('zones').select('id, slug, name, city').eq('active', true).order('city').order('name')
    if (error) fail('zones', error)
    return (data ?? []) as Zone[]
  },

  async addresses(clientId) {
    const { data, error } = await supabase()
      .from('client_addresses')
      .select('id, label, line, zone_id, zones(name)')
      .eq('client_id', clientId)
      .order('is_default', { ascending: false })
      .order('created_at')
    if (error) fail('addresses', error)
    type Row = { id: string; label: string; line: string; zone_id: string; zones: { name: string } | { name: string }[] | null }
    return ((data ?? []) as unknown as Row[]).map((r) => {
      const z = Array.isArray(r.zones) ? r.zones[0] : r.zones
      return { id: r.id, label: r.label, line: r.line, zoneId: r.zone_id, zoneName: z?.name ?? '' }
    })
  },

  async createAddress(clientId, zoneId, line) {
    const existing = await this.addresses(clientId)
    const label = existing.length === 0 ? 'Casa' : `Dirección ${existing.length + 1}`
    const { data, error } = await supabase()
      .from('client_addresses')
      .insert({ client_id: clientId, zone_id: zoneId, line, label, is_default: existing.length === 0 })
      .select('id, label, line, zone_id, zones(name)')
      .single()
    if (error) fail('createAddress', error)
    const r = data as unknown as { id: string; label: string; line: string; zone_id: string; zones: { name: string } | { name: string }[] | null }
    const z = Array.isArray(r.zones) ? r.zones[0] : r.zones
    return { id: r.id, label: r.label, line: r.line, zoneId: r.zone_id, zoneName: z?.name ?? '' }
  },

  async offerPros(zoneId, serviceId) {
    const { data, error } = await supabase().rpc('offer_pros', { p_zone: zoneId, p_service: serviceId })
    if (error) fail('offerPros', error)
    return Number(data ?? 0)
  },

  async catalogEnabled(zoneId, serviceId) {
    const { data, error } = await supabase().rpc('catalog_enabled', { p_zone: zoneId, p_service: serviceId })
    if (error) fail('catalogEnabled', error)
    return Boolean(data)
  },

  async proBySlug(slug) {
    const { data, error } = await supabase()
      .from('pros')
      .select('id, slug, display_name, zone_id')
      .eq('slug', slug)
      .eq('status', 'verificada')
      .is('deleted_at', null)
      .maybeSingle()
    if (error) fail('proBySlug', error)
    const p = data as { id: string; slug: string; display_name: string; zone_id: string } | null
    return p ? { id: p.id, slug: p.slug, displayName: p.display_name, zoneId: p.zone_id } : null
  },

  async proOffersService(proId, serviceId) {
    const { data, error } = await supabase()
      .from('pro_services')
      .select('pro_id')
      .eq('pro_id', proId)
      .eq('service_id', serviceId)
      .eq('active', true)
      .limit(1)
    if (error) fail('proOffersService', error)
    return (data?.length ?? 0) > 0
  },

  async availableStarts(zoneId, serviceId, date, proId) {
    const { data, error } = await supabase().rpc('available_starts', { p_zone: zoneId, p_service: serviceId, p_date: date, p_pro: proId })
    if (error) fail('availableStarts', error)
    return ((data ?? []) as { starts_at: string }[]).map((r) => new Date(r.starts_at).toISOString())
  },

  async bookableDays(zoneId, serviceId, from, days, proId) {
    const { data, error } = await supabase().rpc('bookable_days', { p_zone: zoneId, p_service: serviceId, p_from: from, p_days: days, p_pro: proId })
    if (error) fail('bookableDays', error)
    return ((data ?? []) as { day: string }[]).map((r) => r.day)
  },

  async createRequest(r) {
    const { data, error } = await supabase()
      .from('requests')
      .insert({
        client_id: r.clientId,
        service_id: r.serviceId,
        zone_id: r.zoneId,
        address_id: r.addressId,
        requested_at: r.requestedAt,
        notes: r.notes,
        status: r.status,
        preferred_pro_id: r.preferredProId,
        source_ref: r.sourceRef,
        notify_when_open: r.notifyWhenOpen,
        channel: CHANNEL,
      })
      .select('id')
      .single()
    if (error) fail('createRequest', error)
    return (data as { id: string }).id
  },

  async lastOrder(clientId) {
    const { data, error } = await supabase().rpc('client_last_order', { p_client: clientId })
    if (error) fail('lastOrder', error)
    const r = (data as LastOrderRow[] | null)?.[0]
    if (!r) return null
    return {
      service: {
        id: r.service_id, slug: r.service_slug, name: r.service_name, categoryId: r.category_id, categoryName: r.category_name,
        price: r.price === null ? null : Number(r.price), durationMin: r.duration_min ?? 60, requiresAdvance: !!r.requires_advance_booking,
      },
      zoneId: r.zone_id, zoneName: r.zone_name, zoneSlug: r.zone_slug,
      addressId: r.address_id, addressLine: r.address_line,
      pro: r.pro_id ? { id: r.pro_id, slug: r.pro_slug ?? '', displayName: r.pro_name ?? '', zoneId: r.zone_id } : null,
    }
  },

  async openRequest(clientId) {
    const { data, error } = await supabase()
      .from('requests')
      .select('id, requested_at, status, services(name)')
      .eq('client_id', clientId)
      .in('status', ['abierta', 'despachando'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) fail('openRequest', error)
    if (!data) return null
    const r = data as unknown as { id: string; requested_at: string | null; status: string; services: { name: string } | { name: string }[] | null }
    const s = Array.isArray(r.services) ? r.services[0] : r.services
    return { id: r.id, requestedAt: r.requested_at, status: r.status, serviceName: s?.name ?? '' }
  },

  async cancelRequest(requestId) {
    const { data, error } = await supabase()
      .from('requests')
      .update({ status: 'cancelada' })
      .eq('id', requestId)
      .in('status', ['abierta', 'despachando'])
      .select('id')
    if (error) fail('cancelRequest', error)
    return (data?.length ?? 0) > 0
  },

  activeJob: (clientId) => fetchJobCard({ clientId }),
  recentJob: (clientId) => fetchJobCard({ clientId, closed: true }),

  async ratePro(jobId, score) {
    const { error } = await supabase().from('ratings').upsert({ job_id: jobId, direction: 'cliente_a_pro', score }, { onConflict: 'job_id,direction' })
    if (error) fail('ratePro', error)
  },

  async commentRating(jobId, comment) {
    const { error } = await supabase().from('ratings').update({ comment }).eq('job_id', jobId).eq('direction', 'cliente_a_pro')
    if (error) fail('commentRating', error)
  },

  async declareTip(jobId, amount) {
    const { error } = await supabase().from('tips').upsert({ job_id: jobId, amount, declared_at: new Date().toISOString() }, { onConflict: 'job_id' })
    if (error) fail('declareTip', error)
  },

  async openDispute(jobId, reason) {
    const { data, error } = await supabase().rpc('open_dispute', { p_job: jobId, p_by: 'cliente', p_reason: reason })
    if (error) fail('openDispute', error)
    return data as DisputeOutcome
  },

  async payoutAccount(proId) {
    const { data, error } = await supabase().from('pro_payout_accounts').select('bank, account_type, account_number, holder_name').eq('pro_id', proId).maybeSingle()
    if (error) fail('payoutAccount', error)
    if (!data) return null
    const r = data as { bank: string; account_type: string | null; account_number: string; holder_name: string }
    return { bank: r.bank, accountType: r.account_type, accountNumber: r.account_number, holderName: r.holder_name }
  },

  async cancelJobByClient(jobId) {
    const { data, error } = await supabase().rpc('cancel_job_by_client', { p_job: jobId })
    if (error) fail('cancelJobByClient', error)
    const r = (data as { late: boolean; pro_id: string; pro_phone: string; scheduled_at: string }[] | null)?.[0]
    return r ? { late: r.late, proPhone: r.pro_phone, scheduledAt: new Date(r.scheduled_at).toISOString() } : null
  },
}
