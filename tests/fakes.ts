// In-memory stand-ins for Supabase and WhatsApp so the client flow, the dispatcher and the pro bot run end to end
// in a unit test. One FakeDb plays the three database interfaces so the pieces share state like they do in Supabase.

import type { Button, ListSection, Incoming } from '../lib/whatsapp'
import type { Address, Category, Client, ClientDb, DisputeOutcome, JobCard, LastOrder, NewRequest, OpenRequest, PayoutAccount, ProRef, Service, Session, SessionContext, Zone } from '../lib/clientes/db'
import type { DispatchDb, NewOffer, PendingRequest, ProReply } from '../lib/despacho/db'
import type { Block, PaymentStatus, ProDb, ProInfo, ProSession } from '../lib/pros/bot'
import type { DelayOutcome, NewMessage, ProgressOutcome, ProgressStep, ReadyOutcome, RelayDb } from '../lib/relay/db'
import type { DueReminder, ReminderDb, ReminderKind } from '../lib/recordatorios/db'
import type { MediaBridge } from '../lib/relay/relay'
import type { BotDeps, Outbox } from '../lib/clientes/bot'
import { handleClientMessage } from '../lib/clientes/bot'

export type Sent =
  | { kind: 'text'; to: string; body: string }
  | { kind: 'buttons'; to: string; body: string; buttons: Button[] }
  | { kind: 'list'; to: string; body: string; label: string; sections: ListSection[] }
  | { kind: 'template'; to: string; body: string; name: string; lang: string; params: string[]; payloads: string[] }
  | { kind: 'image'; to: string; body: string; url: string }
  | { kind: 'media'; to: string; body: string; mediaKind: string; mediaId: string; filename?: string }
  | { kind: 'location'; to: string; body: string; lat: number; lng: number }

export class FakeWa implements Outbox {
  sent: Sent[] = []
  async text(to: string, body: string) { this.sent.push({ kind: 'text', to, body }) }
  async buttons(to: string, body: string, buttons: Button[]) { this.sent.push({ kind: 'buttons', to, body, buttons }) }
  async list(to: string, body: string, label: string, sections: ListSection[]) { this.sent.push({ kind: 'list', to, body, label, sections }) }
  async template(to: string, name: string, lang: string, params: string[], payloads: string[]) {
    this.sent.push({ kind: 'template', to, body: params.join(' · '), name, lang, params, payloads })
  }
  async image(to: string, url: string, caption?: string) { this.sent.push({ kind: 'image', to, body: caption ?? '', url }) }
  /** RelayOutbox name for the same thing. */
  imageLink(to: string, url: string, caption?: string) { return this.image(to, url, caption) }
  async media(to: string, mediaKind: string, mediaId: string, caption?: string, filename?: string) {
    this.sent.push({ kind: 'media', to, body: caption ?? '', mediaKind, mediaId, ...(filename ? { filename } : {}) })
  }
  async location(to: string, loc: { lat: number; lng: number }) { this.sent.push({ kind: 'location', to, body: 'ubicación', lat: loc.lat, lng: loc.lng }) }
  /** Messages sent since the last call. */
  drain(): Sent[] { const out = this.sent; this.sent = []; return out }
}

/** Media moves between lines by id; photos land in a fake bucket. */
export class FakeMedia implements MediaBridge {
  transfers: { mediaId: string; to: string }[] = []
  photos: { path: string; mediaId: string }[] = []
  async transfer(mediaId: string, _mime: string, to: string) { this.transfers.push({ mediaId, to }); return `${mediaId}@${to}` }
  async storePhoto(mediaId: string, _mime: string, jobId: string, messageId: string) {
    const path = `${jobId}/${messageId}.jpg`
    this.photos.push({ path, mediaId })
    return path
  }
}

// Fixtures ------------------------------------------------------------------------------------

export const ZONE_NACO: Zone = { id: 'z-naco', slug: 'naco', name: 'Naco', city: 'Santo Domingo' }
export const ZONE_PIANTINI: Zone = { id: 'z-piantini', slug: 'piantini', name: 'Piantini', city: 'Santo Domingo' }
export const ZONE_STI: Zone = { id: 'z-sti', slug: 'los-jardines', name: 'Los Jardines', city: 'Santiago de los Caballeros' }

export const CAT_UNAS: Category = { id: 'c-unas', slug: 'unas', name: 'Uñas' }
export const CAT_MAQ: Category = { id: 'c-maq', slug: 'maquillaje', name: 'Maquillaje' }

export const SVC_MANICURE: Service = { id: 's-mani', slug: 'manicure', name: 'Manicure', categoryId: 'c-unas', categoryName: 'Uñas', price: 700, durationMin: 60, requiresAdvance: false }
export const SVC_MANIPEDI: Service = { id: 's-manipedi', slug: 'manicure_pedicure', name: 'Manicure + pedicure', categoryId: 'c-unas', categoryName: 'Uñas', price: 1400, durationMin: 110, requiresAdvance: false }
export const SVC_NOVIA: Service = { id: 's-novia', slug: 'maquillaje_novia', name: 'Maquillaje de novia', categoryId: 'c-maq', categoryName: 'Maquillaje', price: 5000, durationMin: 120, requiresAdvance: true }

export const PRO_ANA: ProRef = { id: 'p-ana', slug: 'ana-r', displayName: 'Ana Rodríguez', zoneId: 'z-naco' }
export const PRO_BEA: ProRef = { id: 'p-bea', slug: 'bea-p', displayName: 'Bea Pérez', zoneId: 'z-naco' }
export const PRO_CARLA: ProRef = { id: 'p-carla', slug: 'carla-g', displayName: 'Carla Gómez', zoneId: 'z-naco' }

/** wa_id (digits) of each pro; pros.phone keeps the "+". */
export const WA_ANA = '18090000101'
export const WA_BEA = '18090000102'
export const WA_CARLA = '18090000103'

/** 10:00 am in Santo Domingo on 22 dec 2026. */
export const NOW = new Date('2026-12-22T14:00:00Z')
export const TODAY = '2026-12-22'
export const TOMORROW = '2026-12-23'

/** ISO instant for a local Santo Domingo time (UTC-4) on a date. */
export function sd(date: string, hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number)
  return new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), h + 4, m)).toISOString()
}

type Start = { iso: string; pros: string[] }
type Req = Omit<NewRequest, 'status'> & {
  id: string; status: string; createdAt: string
  dispatchStartedAt: string | null; updateSentAt: string | null; altSentAt: string | null; paused: boolean
}
type Offer = { id: string; requestId: string; proId: string; rank: number; sentAt: string; expiresAt: string; response: string | null; slotAt: string }
type Job = {
  id: string; requestId: string; proId: string; offerId: string; status: string; scheduledAt: string; durationMin: number; cancelledBy: string | null
  completedAt?: string | null; closedAt?: string | null; guaranteeUntil?: string | null
  createdAt?: string; onWayAt?: string | null; arrivedAt?: string | null; reminderSentAt?: string | null; ratingReminderSentAt?: string | null
}
type Rating = { jobId: string; direction: 'cliente_a_pro' | 'pro_a_cliente'; score: number; comment: string | null }
type Dispute = { jobId: string; openedBy: string; reason: string; status: string }
type BlockRow = Block & { id: string; proId: string }

const YES = /^\s*(si|sí|s|ok|oka|okey|dale|voy|va|claro|de una|listo|acepto)\s*[!.]*\s*$/i
const NO = /^\s*(no|nel|no puedo|no voy|paso|nop|no gracias)\s*[!.]*\s*$/i
const strip = (s: string) => s.replace(/[ÁÉÍÓÚáéíóú]/g, (c) => 'AEIOUaeiou'['ÁÉÍÓÚáéíóú'.indexOf(c)])

export class FakeDb implements ClientDb, DispatchDb, ProDb, RelayDb, ReminderDb {
  /** The clock the dispatch functions use (the SQL uses now()). */
  clock: () => Date = () => NOW
  settingsRows: Record<string, unknown> = {
    consent_version: '2026-12-v1', terms_url: '', catalog_min_pros: 3,
    offer_ttl_min: 5, dispatch_update_min: 10, dispatch_alt_min: 20, dispatch_escalate_min: 30, late_cancel_hours: 2, guarantee_days: 7,
    cita_reminder_hours: 2, rating_reminder_hours: 12, client_close_hours: 24,
  }
  clients = new Map<string, Client>() // by waId
  sessions = new Map<string, Session>()
  categories: Category[] = [CAT_UNAS, CAT_MAQ]
  services: Service[] = [SVC_MANICURE, SVC_MANIPEDI, SVC_NOVIA]
  zoneRows: Zone[] = [ZONE_NACO, ZONE_PIANTINI, ZONE_STI]
  addressRows: Address[] = []
  pros: ProRef[] = [PRO_ANA, PRO_BEA, PRO_CARLA]
  proInfo: Record<string, { phone: string; status: string; photo: string | null }> = {
    'p-ana': { phone: `+${WA_ANA}`, status: 'verificada', photo: 'https://x/ana.jpg' },
    'p-bea': { phone: `+${WA_BEA}`, status: 'verificada', photo: null },
    'p-carla': { phone: `+${WA_CARLA}`, status: 'pendiente', photo: null },
  }
  proServices: Record<string, string[]> = { 'p-ana': ['s-mani', 's-manipedi'], 'p-bea': ['s-mani'], 'p-carla': ['s-mani'] }
  /** zoneId → serviceId → date → starts (the grid the client sees) */
  starts: Record<string, Record<string, Record<string, Start[]>>> = {}
  /** zoneId → serviceId → verified pros offering it */
  offer: Record<string, Record<string, number>> = { 'z-naco': { 's-mani': 2, 's-manipedi': 1, 's-novia': 0 } }
  catalog: Record<string, boolean> = { 'z-naco:s-mani': true }
  requests: Req[] = []
  offers: Offer[] = []
  jobs: Job[] = []
  blocks: BlockRow[] = []
  messages: NewMessage[] = []
  photos: { jobId: string; path: string }[] = []
  ratings: Rating[] = []
  tips: { jobId: string; amount: number }[] = []
  disputes: Dispute[] = []
  payments: { jobId: string; status: PaymentStatus }[] = []
  payouts: Record<string, PayoutAccount> = {}
  proSessions = new Map<string, ProSession>()
  private seq = 0

  id(prefix: string) { return `${prefix}-${++this.seq}` }
  private now() { return this.clock() }
  private nowIso() { return this.now().toISOString() }

  // ClientDb ------------------------------------------------------------------------------------
  async settings() { return this.settingsRows }
  async findClientByWa(waId: string) { return this.clients.get(waId) ?? null }
  async createClient(waId: string, firstName: string, consentVersion: string) {
    const c: Client = { id: this.id('cli'), firstName, consentAt: `${consentVersion}@${NOW.toISOString()}` }
    this.clients.set(waId, c)
    return c
  }
  async getSession(waId: string) { return this.sessions.get(waId) ?? null }
  async saveSession(waId: string, state: string, context: SessionContext) { this.sessions.set(waId, { state, context: { ...context } }) }
  async menuCategories() { return this.categories }
  async servicesOf(categoryId: string) { return this.services.filter((s) => s.categoryId === categoryId) }
  async findService(slugOrName: string) {
    const n = slugOrName.toLowerCase()
    return this.services.find((s) => s.slug === n || s.name.toLowerCase() === n) ?? null
  }
  async zones() { return this.zoneRows }
  async addresses(clientId: string) { return this.addressRows.filter((a) => a.id.startsWith(`addr-${clientId}-`)) }
  async createAddress(clientId: string, zoneId: string, line: string) {
    const n = (await this.addresses(clientId)).length
    const a: Address = { id: `addr-${clientId}-${n + 1}`, label: n === 0 ? 'Casa' : `Dirección ${n + 1}`, line, zoneId, zoneName: this.zoneRows.find((z) => z.id === zoneId)?.name ?? '' }
    this.addressRows.push(a)
    return a
  }
  async offerPros(zoneId: string, serviceId: string) { return this.offer[zoneId]?.[serviceId] ?? 0 }
  async catalogEnabled(zoneId: string, serviceId: string) { return this.catalog[`${zoneId}:${serviceId}`] ?? false }
  async proBySlug(slug: string) { return this.pros.find((p) => p.slug === slug) ?? null }
  async proOffersService(proId: string, serviceId: string) { return (this.proServices[proId] ?? []).includes(serviceId) }
  async availableStarts(zoneId: string, serviceId: string, date: string, proId: string | null) {
    return (this.starts[zoneId]?.[serviceId]?.[date] ?? []).filter((s) => !proId || s.pros.includes(proId)).map((s) => s.iso)
  }
  async bookableDays(zoneId: string, serviceId: string, from: string, days: number, proId: string | null) {
    const out: string[] = []
    for (let i = 0; i < days; i++) {
      const d = new Date(`${from}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + i)
      const date = d.toISOString().slice(0, 10)
      if ((await this.availableStarts(zoneId, serviceId, date, proId)).length) out.push(date)
    }
    return out
  }
  async createRequest(r: NewRequest) {
    const id = this.id('req')
    this.requests.push({ ...r, id, createdAt: this.nowIso(), dispatchStartedAt: null, updateSentAt: null, altSentAt: null, paused: false })
    return id
  }
  async openRequest(clientId: string): Promise<OpenRequest | null> {
    const r = [...this.requests].reverse().find((x) => x.clientId === clientId && (x.status === 'abierta' || x.status === 'despachando'))
    if (!r) return null
    return { id: r.id, requestedAt: r.requestedAt, status: r.status, serviceName: this.services.find((s) => s.id === r.serviceId)?.name ?? '' }
  }
  async cancelRequest(requestId: string) {
    const r = this.requests.find((x) => x.id === requestId && (x.status === 'abierta' || x.status === 'despachando'))
    if (!r) return false
    r.status = 'cancelada'
    return true
  }
  async activeJob(clientId: string) {
    const live = this.jobs
      .filter((j) => ['aceptado', 'activo', 'esperando_cliente'].includes(j.status) && this.req(j.requestId).clientId === clientId)
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
    return live.length ? this.card(live[0]) : null
  }
  async cancelJobByClient(jobId: string) {
    const j = this.jobs.find((x) => x.id === jobId && (x.status === 'aceptado' || x.status === 'activo'))
    if (!j) return null
    j.status = 'cancelado'; j.cancelledBy = 'cliente'
    this.req(j.requestId).status = 'cancelada'
    const hours = Number(this.settingsRows.late_cancel_hours ?? 2)
    const late = new Date(j.scheduledAt).getTime() - this.now().getTime() < hours * 3600_000
    return { late, proPhone: this.proInfo[j.proId].phone, scheduledAt: j.scheduledAt }
  }
  async recentJob(clientId: string) {
    const today = sdDate(this.nowIso())
    const live = this.jobs
      .filter((j) => ['esperando_cliente', 'cerrado', 'en_disputa'].includes(j.status) && this.req(j.requestId).clientId === clientId)
      .filter((j) => !j.guaranteeUntil || j.guaranteeUntil >= today)
      .sort((a, b) => (b.completedAt ?? b.scheduledAt).localeCompare(a.completedAt ?? a.scheduledAt))
    return live.length ? this.card(live[0]) : null
  }
  private upsertRating(jobId: string, direction: Rating['direction'], score: number) {
    const r = this.ratings.find((x) => x.jobId === jobId && x.direction === direction)
    if (r) r.score = score
    else this.ratings.push({ jobId, direction, score, comment: null })
  }
  async ratePro(jobId: string, score: number) {
    this.upsertRating(jobId, 'cliente_a_pro', score)
    const j = this.jobs.find((x) => x.id === jobId)
    if (j && j.status === 'esperando_cliente') this.closeJob(j)   // trg_rating_closes
  }
  private closeJob(j: Job) {
    j.status = 'cerrado'
    j.closedAt = this.nowIso()
    j.guaranteeUntil = sdDate(new Date(this.now().getTime() + Number(this.settingsRows.guarantee_days ?? 7) * 86400_000).toISOString())
  }
  async commentRating(jobId: string, comment: string) {
    const r = this.ratings.find((x) => x.jobId === jobId && x.direction === 'cliente_a_pro')
    if (r) r.comment = comment
  }
  async declareTip(jobId: string, amount: number) {
    this.tips = this.tips.filter((t) => t.jobId !== jobId).concat({ jobId, amount })
  }
  async openDispute(jobId: string, reason: string): Promise<DisputeOutcome> {
    const j = this.jobs.find((x) => x.id === jobId)
    if (!j || !['cerrado', 'en_disputa'].includes(j.status)) return 'not_closed'
    if (j.status === 'en_disputa') return 'already'
    if (!j.guaranteeUntil || j.guaranteeUntil < sdDate(this.nowIso())) return 'expired'
    this.disputes.push({ jobId, openedBy: 'cliente', reason, status: 'abierta' })
    j.status = 'en_disputa'
    return 'ok'
  }
  async payoutAccount(proId: string) { return this.payouts[proId] ?? null }

  // RelayDb -------------------------------------------------------------------------------------
  async jobForPro(proId: string) {
    const live = this.jobs.filter((j) => j.proId === proId && (j.status === 'aceptado' || j.status === 'activo'))
      .sort((a, b) => (a.status === 'activo' ? -1 : 0) - (b.status === 'activo' ? -1 : 0) || a.scheduledAt.localeCompare(b.scheduledAt))
    return live.length ? this.card(live[0]) : null
  }
  async recordMessage(m: NewMessage) {
    this.messages.push(m)
    if (!m.blocked && (m.direction === 'cliente_a_pro' || m.direction === 'pro_a_cliente')) {
      const j = this.jobs.find((x) => x.id === m.jobId)
      if (j && j.status === 'aceptado') j.status = 'activo'   // trg_message_activates_job
    }
  }
  async addJobPhoto(jobId: string, path: string) {
    this.photos.push({ jobId, path })
    return this.photos.filter((p) => p.jobId === jobId).length
  }
  async photoLinks(jobId: string) { return this.photos.filter((p) => p.jobId === jobId).map((p) => `https://signed/${p.path}`) }
  async markReady(jobId: string): Promise<ReadyOutcome> {
    const j = this.jobs.find((x) => x.id === jobId)
    if (!j || !['aceptado', 'activo'].includes(j.status)) return 'not_open'
    if (!this.photos.some((p) => p.jobId === jobId)) return 'no_photos'
    j.status = 'esperando_cliente'; j.completedAt = this.nowIso()
    return 'ok'
  }
  async delayJob(jobId: string, atIso: string): Promise<DelayOutcome> {
    const j = this.jobs.find((x) => x.id === jobId)
    if (!j || !['aceptado', 'activo'].includes(j.status)) return 'not_open'
    const s = new Date(atIso).getTime(), e = s + j.durationMin * 60_000
    if (this.jobs.some((o) => o.id !== j.id && o.proId === j.proId && o.status !== 'cancelado' && new Date(o.scheduledAt).getTime() < e && new Date(o.scheduledAt).getTime() + o.durationMin * 60_000 > s)) return 'overlap'
    j.scheduledAt = atIso
    return 'ok'
  }
  async progress(jobId: string, step: ProgressStep): Promise<ProgressOutcome> {
    const j = this.jobs.find((x) => x.id === jobId)
    if (!j || !['aceptado', 'activo'].includes(j.status)) return 'not_open'
    if (step === 'en_camino') {
      if (j.onWayAt) return 'already'
      j.onWayAt = this.nowIso()
    } else {
      if (j.arrivedAt) return 'already'
      j.arrivedAt = this.nowIso(); j.onWayAt = j.onWayAt ?? j.arrivedAt
    }
    return 'ok'
  }
  async lastOrder(clientId: string): Promise<LastOrder | null> {
    const j = this.jobs
      .filter((x) => ['cerrado', 'en_disputa'].includes(x.status) && this.req(x.requestId).clientId === clientId)
      .sort((a, b) => (b.closedAt ?? b.completedAt ?? b.scheduledAt).localeCompare(a.closedAt ?? a.completedAt ?? a.scheduledAt))[0]
    if (!j) return null
    const r = this.req(j.requestId)
    const service = this.services.find((s) => s.id === r.serviceId)!
    const zone = this.zoneRows.find((z) => z.id === r.zoneId)!
    const addr = this.addressRows.find((a) => a.id === r.addressId)
    const score = this.ratings.find((x) => x.jobId === j.id && x.direction === 'cliente_a_pro')?.score ?? 0
    const pro = this.pros.find((p) => p.id === j.proId)
    const bookable = pro && this.proInfo[pro.id]?.status === 'verificada' && score >= 4
    return {
      service, zoneId: zone.id, zoneName: zone.name, zoneSlug: zone.slug,
      addressId: addr?.id ?? null, addressLine: addr?.line ?? null,
      pro: bookable ? pro : null,
    }
  }
  // reminders (0025) ------------------------------------------------------------------------------
  /** Same rule as reminder_due_at(): N h before, never before 07:30 local → the evening before at 19:30. */
  reminderDueAt(scheduledAt: string): number {
    const hours = Number(this.settingsRows.cita_reminder_hours ?? 2)
    const due = new Date(scheduledAt).getTime() - hours * 3600_000
    const local = new Date(due - 4 * 3600_000)                       // Santo Domingo, fixed UTC-4
    const minutes = local.getUTCHours() * 60 + local.getUTCMinutes()
    if (minutes >= 7 * 60 + 30) return due
    const day = local.toISOString().slice(0, 10)
    return new Date(sd(addDaysIso(day, -1), '19:30')).getTime()
  }
  async due(): Promise<DueReminder[]> {
    const now = this.now().getTime()
    const out: DueReminder[] = []
    const ratingH = Number(this.settingsRows.rating_reminder_hours ?? 12), closeH = Number(this.settingsRows.client_close_hours ?? 24)
    for (const j of [...this.jobs].sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))) {
      const c = this.card(j)
      const base = { jobId: j.id, scheduledAt: j.scheduledAt, serviceName: c.serviceName, proPhone: c.proPhone, proName: c.proName, clientWa: c.clientWa, clientName: c.clientName, addressLine: c.addressLine }
      const due = this.reminderDueAt(j.scheduledAt)
      if (['aceptado', 'activo'].includes(j.status) && !j.reminderSentAt && new Date(j.scheduledAt).getTime() > now && due <= now
          && new Date(j.createdAt ?? 0).getTime() < due) out.push({ kind: 'cita', ...base })
      if (j.status === 'esperando_cliente' && !j.ratingReminderSentAt && j.completedAt && !c.ratedByClient) {
        const done = new Date(j.completedAt).getTime()
        if (done + ratingH * 3600_000 <= now && done + closeH * 3600_000 > now) out.push({ kind: 'rating', ...base })
      }
    }
    return out
  }
  async markSent(jobId: string, kind: ReminderKind) {
    const j = this.jobs.find((x) => x.id === jobId)!
    if (kind === 'cita') j.reminderSentAt = this.nowIso(); else j.ratingReminderSentAt = this.nowIso()
  }

  // DispatchDb ----------------------------------------------------------------------------------
  async expireOffers() {
    const t = this.now().getTime()
    for (const o of this.offers) if (o.response === null && new Date(o.expiresAt).getTime() <= t) o.response = 'sin_respuesta'
  }
  async pending(requestId?: string): Promise<PendingRequest[]> {
    return this.requests
      .filter((r) => (r.status === 'abierta' || r.status === 'despachando') && r.requestedAt && (!requestId || r.id === requestId))
      .map((r) => {
        const svc = this.services.find((s) => s.id === r.serviceId)!
        const zone = this.zoneRows.find((z) => z.id === r.zoneId)!
        const [wa, client] = [...this.clients.entries()].find(([, c]) => c.id === r.clientId) ?? [null, null]
        const pref = this.pros.find((p) => p.id === r.preferredProId)
        return {
          id: r.id, status: r.status, createdAt: r.createdAt,
          clientId: r.clientId, clientWa: wa, clientName: client?.firstName ?? '',
          serviceId: svc.id, serviceSlug: svc.slug, serviceName: svc.name, price: svc.price, durationMin: svc.durationMin,
          zoneId: zone.id, zoneName: zone.name, zoneSlug: zone.slug,
          addressLine: this.addressRows.find((a) => a.id === r.addressId)?.line ?? null, notes: r.notes,
          requestedAt: r.requestedAt!,
          preferredProId: r.preferredProId, preferredProName: pref?.displayName ?? null,
          dispatchStartedAt: r.dispatchStartedAt, updateSentAt: r.updateSentAt, altSentAt: r.altSentAt, paused: r.paused,
          offersSent: this.offers.filter((o) => o.requestId === r.id && o.slotAt === r.requestedAt).length,
          offerPending: this.offers.some((o) => o.requestId === r.id && this.isPending(o)),
        }
      })
  }
  private isPending(o: Offer) { return o.response === null && new Date(o.expiresAt).getTime() > this.now().getTime() }
  private req(id: string) { return this.requests.find((r) => r.id === id)! }
  private free(proId: string, startIso: string, dur: number) {
    const s = new Date(startIso).getTime(), e = s + dur * 60_000
    const covered = this.blocks.some((b) => b.proId === proId && new Date(b.startsAt).getTime() <= s && new Date(b.endsAt).getTime() >= e)
    const busy = this.jobs.some((j) => j.proId === proId && j.status !== 'cancelado' && new Date(j.scheduledAt).getTime() < e && new Date(j.scheduledAt).getTime() + j.durationMin * 60_000 > s)
    return covered && !busy
  }
  /** Mirrors dispatch_candidates: verified, zone, service, block, no overlap, not asked for this request, nothing pending elsewhere. */
  candidates(r: Req): ProRef[] {
    const dur = this.services.find((s) => s.id === r.serviceId)!.durationMin
    return this.pros
      .filter((p) => this.proInfo[p.id].status === 'verificada' && p.zoneId === r.zoneId && (this.proServices[p.id] ?? []).includes(r.serviceId))
      .filter((p) => this.free(p.id, r.requestedAt!, dur))
      .filter((p) => !this.offers.some((o) => o.requestId === r.id && o.proId === p.id && o.slotAt === r.requestedAt))
      .filter((p) => !this.offers.some((o) => o.proId === p.id && this.isPending(o)))
      .sort((a, b) => Number(b.id === r.preferredProId) - Number(a.id === r.preferredProId))
  }
  async nextOffer(requestId: string): Promise<NewOffer | null> {
    const r = this.req(requestId)
    if (!(r.status === 'abierta' || r.status === 'despachando') || !r.requestedAt) return null
    r.status = 'despachando'; r.dispatchStartedAt ??= this.nowIso()
    if (r.paused || this.offers.some((o) => o.requestId === r.id && this.isPending(o))) return null
    const [p] = this.candidates(r)
    if (!p) return null
    const ttl = Number(this.settingsRows.offer_ttl_min ?? 5)
    const o: Offer = { id: this.id('off'), requestId: r.id, proId: p.id, rank: this.offers.filter((x) => x.requestId === r.id && x.slotAt === r.requestedAt).length + 1, sentAt: this.nowIso(), expiresAt: new Date(this.now().getTime() + ttl * 60_000).toISOString(), response: null, slotAt: r.requestedAt! }
    this.offers.push(o)
    return { offerId: o.id, proId: p.id, proPhone: this.proInfo[p.id].phone, proName: p.displayName, rank: o.rank, expiresAt: o.expiresAt }
  }
  async alternatives(requestId: string) {
    const r = this.req(requestId)
    const t = new Date(r.requestedAt!).getTime()
    return Object.values(this.starts[r.zoneId]?.[r.serviceId] ?? {})
      .flat()
      .map((s) => s.iso)
      .filter((iso) => iso !== r.requestedAt)
      .sort((a, b) => Math.abs(new Date(a).getTime() - t) - Math.abs(new Date(b).getTime() - t))
      .slice(0, 6)
  }
  async markUpdateSent(id: string) { this.req(id).updateSentAt = this.nowIso() }
  async markAltSent(id: string) { this.req(id).altSentAt = this.nowIso() }
  async setPaused(id: string, paused: boolean) { this.req(id).paused = paused }
  async dropPreferredPro(id: string) { this.req(id).preferredProId = null }
  async reschedule(id: string, requestedAt: string) {
    Object.assign(this.req(id), { requestedAt, preferredProId: null, status: 'abierta', dispatchStartedAt: null, updateSentAt: null, altSentAt: null, paused: false })
  }
  async closeWithoutOffer(id: string) { Object.assign(this.req(id), { status: 'sin_oferta', paused: false }) }
  async proReply(proId: string, text: string): Promise<ProReply> {
    const none: ProReply = { outcome: 'none', offerId: null, requestId: null, jobId: null }
    const o = [...this.offers].reverse().find((x) => x.proId === proId && this.isPending(x))
    if (!o) return none
    const t = strip(text)
    const out = (outcome: ProReply['outcome'], jobId: string | null = null): ProReply => ({ outcome, offerId: o.id, requestId: o.requestId, jobId })
    if (YES.test(t)) o.response = 'si'
    else if (NO.test(t)) { o.response = 'no'; return out('no') }
    else return out('invalida')
    const r = this.req(o.requestId)
    if (!(r.status === 'abierta' || r.status === 'despachando')) return out('request_closed')
    const dur = this.services.find((s) => s.id === r.serviceId)!.durationMin
    const s = new Date(r.requestedAt!).getTime(), e = s + dur * 60_000
    if (this.jobs.some((j) => j.proId === proId && j.status !== 'cancelado' && new Date(j.scheduledAt).getTime() < e && new Date(j.scheduledAt).getTime() + j.durationMin * 60_000 > s)) return out('overlap')
    const j: Job = { id: this.id('job'), requestId: r.id, proId, offerId: o.id, status: 'aceptado', scheduledAt: r.requestedAt!, durationMin: dur, cancelledBy: null, createdAt: this.nowIso() }
    this.jobs.push(j)
    r.status = 'asignada'; r.paused = false
    for (const x of this.offers) if (x.requestId === r.id && x.id !== o.id && x.response === null) x.response = 'sin_respuesta'
    return out('job', j.id)
  }
  async jobCard(jobId: string) {
    const j = this.jobs.find((x) => x.id === jobId)
    return j ? this.card(j) : null
  }
  private card(j: Job): JobCard {
    const r = this.req(j.requestId)
    const svc = this.services.find((s) => s.id === r.serviceId)!
    const pro = this.pros.find((p) => p.id === j.proId)!
    const info = this.proInfo[j.proId]
    const [wa, client] = [...this.clients.entries()].find(([, c]) => c.id === r.clientId) ?? [null, null]
    return {
      jobId: j.id, status: j.status, scheduledAt: j.scheduledAt, durationMin: j.durationMin,
      requestId: r.id, serviceName: svc.name, price: svc.price, notes: r.notes,
      proId: pro.id, proPhone: info.phone, proName: pro.displayName, proPhotoUrl: info.photo, proRating: null, proRatingCount: 0, proJobsClosed: 0,
      clientId: r.clientId, clientWa: wa, clientName: client?.firstName ?? '',
      addressLine: this.addressRows.find((a) => a.id === r.addressId)?.line ?? null,
      zoneName: this.zoneRows.find((z) => z.id === r.zoneId)?.name ?? '',
      photos: this.photos.filter((p) => p.jobId === j.id).length,
      completedAt: j.completedAt ?? null, closedAt: j.closedAt ?? null, guaranteeUntil: j.guaranteeUntil ?? null,
      ratedByClient: this.ratings.some((x) => x.jobId === j.id && x.direction === 'cliente_a_pro'),
      ratedByPro: this.ratings.some((x) => x.jobId === j.id && x.direction === 'pro_a_cliente'),
      onWayAt: j.onWayAt ?? null, arrivedAt: j.arrivedAt ?? null,
    }
  }
  async setClientSession(waId: string, _clientId: string, state: string, context: Record<string, unknown>) {
    this.sessions.set(waId, { state, context: { ...context } })
  }

  // ProDb ---------------------------------------------------------------------------------------
  async proByWa(waId: string): Promise<ProInfo | null> {
    const phone = waId.startsWith('+') ? waId : `+${waId}`
    const id = Object.keys(this.proInfo).find((k) => this.proInfo[k].phone === phone)
    if (!id) return null
    const p = this.pros.find((x) => x.id === id)!
    return { id, phone, displayName: p.displayName, status: this.proInfo[id].status }
  }
  async setAvailability(proId: string, startsAt: string, endsAt: string): Promise<Block> {
    const s = new Date(startsAt).getTime(), e = new Date(endsAt).getTime()
    const overlapping = this.blocks.filter((b) => b.proId === proId && new Date(b.startsAt).getTime() < e && new Date(b.endsAt).getTime() > s)
    const merged: BlockRow = {
      id: this.id('blk'), proId,
      startsAt: new Date(Math.min(s, ...overlapping.map((b) => new Date(b.startsAt).getTime()))).toISOString(),
      endsAt: new Date(Math.max(e, ...overlapping.map((b) => new Date(b.endsAt).getTime()))).toISOString(),
    }
    this.blocks = this.blocks.filter((b) => !overlapping.includes(b)).concat(merged)
    return { startsAt: merged.startsAt, endsAt: merged.endsAt }
  }
  async clearAvailability(proId: string, date: string) {
    const before = this.blocks.length
    this.blocks = this.blocks.filter((b) => !(b.proId === proId && sdDate(b.startsAt) === date))
    return before - this.blocks.length
  }
  async availability(proId: string, fromIso: string): Promise<Block[]> {
    return this.blocks.filter((b) => b.proId === proId && b.endsAt > fromIso).sort((a, b) => a.startsAt.localeCompare(b.startsAt)).map((b) => ({ startsAt: b.startsAt, endsAt: b.endsAt }))
  }
  openJob(proId: string) { return this.jobForPro(proId) }
  async getProSession(waId: string) { return this.proSessions.get(waId) ?? null }
  async saveProSession(waId: string, _proId: string, state: string, context: Record<string, unknown>) { this.proSessions.set(waId, { state, context: { ...context } }) }
  async rateClient(jobId: string, score: number) { this.upsertRating(jobId, 'pro_a_cliente', score) }
  async recordPayment(jobId: string, status: PaymentStatus) { this.payments = this.payments.filter((p) => p.jobId !== jobId).concat({ jobId, status }) }

  // Seeds ---------------------------------------------------------------------------------------

  /** Bookable starts for Naco/manicure tomorrow 9:00–5:00 pm (Ana until 1:00 pm, Bea all day) and the matching blocks. */
  seedNacoTomorrow() {
    const list: Start[] = []
    for (let h = 9; h <= 17; h++) {
      for (const m of ['00', '30']) {
        if (h === 17 && m === '30') continue
        const local = `${h}:${m}`
        const pros = h < 13 ? ['p-ana', 'p-bea'] : ['p-bea']
        list.push({ iso: sd(TOMORROW, local), pros })
      }
    }
    this.starts = { 'z-naco': { 's-mani': { [TOMORROW]: list } } }
    this.blocks = [
      { id: 'blk-ana', proId: 'p-ana', startsAt: sd(TOMORROW, '09:00'), endsAt: sd(TOMORROW, '13:30') },
      { id: 'blk-bea', proId: 'p-bea', startsAt: sd(TOMORROW, '09:00'), endsAt: sd(TOMORROW, '18:00') },
    ]
  }

  /** A registered client with consent, so tests can skip the welcome. */
  seedClient(waId: string, firstName = 'Laura'): Client {
    const c: Client = { id: `cli-${waId.slice(-4)}`, firstName, consentAt: '2026-12-v1@2026-12-01T00:00:00Z' }
    this.clients.set(waId, c)
    return c
  }
}

function addDaysIso(day: string, n: number): string {
  return new Date(new Date(`${day}T00:00:00Z`).getTime() + n * 86400_000).toISOString().slice(0, 10)
}

/** Santo Domingo calendar date of an ISO instant (fixed UTC-4). */
export function sdDate(iso: string): string {
  return new Date(new Date(iso).getTime() - 4 * 3600_000).toISOString().slice(0, 10)
}

// Driver ----------------------------------------------------------------------------------------

export class Conversation {
  db: FakeDb
  wa: FakeWa
  deps: BotDeps
  private n = 0

  constructor(readonly from = '18090005555', extra: Partial<BotDeps> = {}) {
    this.db = (extra.db as FakeDb | undefined) ?? new FakeDb()
    this.wa = (extra.wa as FakeWa | undefined) ?? new FakeWa()
    this.deps = { now: () => NOW, ...extra, db: this.db, wa: this.wa }
  }

  private async deliver(m: Partial<Incoming>): Promise<Sent[]> {
    const msg: Incoming = { id: `wamid.${++this.n}`, from: this.from, type: 'text', text: '', replyId: null, ...m }
    await handleClientMessage(msg, this.deps)
    return this.wa.drain()
  }

  say(text: string) { return this.deliver({ type: 'text', text }) }
  tap(replyId: string, title = replyId) { return this.deliver({ type: 'interactive', text: title, replyId }) }
  media(kind: 'image' | 'audio' | 'video' | 'document' | 'sticker', id: string, caption = '') {
    return this.deliver({ type: kind, media: { kind, id, mimeType: kind === 'image' ? 'image/jpeg' : `${kind}/x`, caption } })
  }
  location(lat: number, lng: number) { return this.deliver({ type: 'location', location: { lat, lng } }) }

  get state() { return this.db.sessions.get(this.from)?.state }
  get ctx() { return (this.db.sessions.get(this.from)?.context ?? {}) as Record<string, unknown> }
}

export function bodies(sent: Sent[]): string[] { return sent.map((s) => s.body) }
export function lastList(sent: Sent[]) { const l = [...sent].reverse().find((s) => s.kind === 'list'); return l && l.kind === 'list' ? l : undefined }
export function lastButtons(sent: Sent[]) { const b = [...sent].reverse().find((s) => s.kind === 'buttons'); return b && b.kind === 'buttons' ? b : undefined }
export function rowIds(sent: Sent[]): string[] { return lastList(sent)?.sections.flatMap((s) => s.rows.map((r) => r.id)) ?? [] }
export function buttonIds(sent: Sent[]): string[] { return lastButtons(sent)?.buttons.map((b) => b.id) ?? [] }
