// In-memory stand-ins for Supabase and WhatsApp so the client flow runs end to end in a unit test.

import type { Button, ListSection, Incoming } from '../lib/whatsapp'
import type { Address, Category, Client, ClientDb, NewRequest, OpenRequest, ProRef, Service, Session, SessionContext, Zone } from '../lib/clientes/db'
import type { BotDeps, Outbox } from '../lib/clientes/bot'
import { handleClientMessage } from '../lib/clientes/bot'

export type Sent =
  | { kind: 'text'; to: string; body: string }
  | { kind: 'buttons'; to: string; body: string; buttons: Button[] }
  | { kind: 'list'; to: string; body: string; label: string; sections: ListSection[] }

export class FakeWa implements Outbox {
  sent: Sent[] = []
  async text(to: string, body: string) { this.sent.push({ kind: 'text', to, body }) }
  async buttons(to: string, body: string, buttons: Button[]) { this.sent.push({ kind: 'buttons', to, body, buttons }) }
  async list(to: string, body: string, label: string, sections: ListSection[]) { this.sent.push({ kind: 'list', to, body, label, sections }) }
  /** Messages sent since the last call. */
  drain(): Sent[] { const out = this.sent; this.sent = []; return out }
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

export class FakeDb implements ClientDb {
  settingsRows: Record<string, unknown> = { consent_version: '2026-12-v1', terms_url: '', catalog_min_pros: 3 }
  clients = new Map<string, Client>() // by waId
  sessions = new Map<string, Session>()
  categories: Category[] = [CAT_UNAS, CAT_MAQ]
  services: Service[] = [SVC_MANICURE, SVC_MANIPEDI, SVC_NOVIA]
  zoneRows: Zone[] = [ZONE_NACO, ZONE_PIANTINI, ZONE_STI]
  addressRows: Address[] = []
  pros: ProRef[] = [PRO_ANA, PRO_BEA]
  proServices: Record<string, string[]> = { 'p-ana': ['s-mani', 's-manipedi'], 'p-bea': ['s-mani'] }
  /** zoneId → serviceId → date → starts */
  starts: Record<string, Record<string, Record<string, Start[]>>> = {}
  /** zoneId → serviceId → verified pros offering it */
  offer: Record<string, Record<string, number>> = { 'z-naco': { 's-mani': 2, 's-manipedi': 1, 's-novia': 0 } }
  catalog: Record<string, boolean> = { 'z-naco:s-mani': true }
  requests: (Omit<NewRequest, 'status'> & { id: string; status: string })[] = []
  private seq = 0

  id(prefix: string) { return `${prefix}-${++this.seq}` }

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
    this.requests.push({ ...r, id })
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

  /** Puts bookable starts for Naco/manicure tomorrow 9:00–5:00 pm, Ana until 1:00 pm, Bea all day. */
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
  }
}

// Driver ----------------------------------------------------------------------------------------

export class Conversation {
  db = new FakeDb()
  wa = new FakeWa()
  deps: BotDeps
  private n = 0

  constructor(readonly from = '18090005555', extra: Partial<BotDeps> = {}) {
    this.deps = { db: this.db, wa: this.wa, now: () => NOW, ...extra }
  }

  private async deliver(m: Partial<Incoming>): Promise<Sent[]> {
    const msg: Incoming = { id: `wamid.${++this.n}`, from: this.from, type: 'text', text: '', replyId: null, ...m }
    await handleClientMessage(msg, this.deps)
    return this.wa.drain()
  }

  say(text: string) { return this.deliver({ type: 'text', text }) }
  tap(replyId: string, title = replyId) { return this.deliver({ type: 'interactive', text: title, replyId }) }

  get state() { return this.db.sessions.get(this.from)?.state }
  get ctx() { return (this.db.sessions.get(this.from)?.context ?? {}) as Record<string, unknown> }
}

export function bodies(sent: Sent[]): string[] { return sent.map((s) => s.body) }
export function lastList(sent: Sent[]) { const l = [...sent].reverse().find((s) => s.kind === 'list'); return l && l.kind === 'list' ? l : undefined }
export function lastButtons(sent: Sent[]) { const b = [...sent].reverse().find((s) => s.kind === 'buttons'); return b && b.kind === 'buttons' ? b : undefined }
export function rowIds(sent: Sent[]): string[] { return lastList(sent)?.sections.flatMap((s) => s.rows.map((r) => r.id)) ?? [] }
export function buttonIds(sent: Sent[]): string[] { return lastButtons(sent)?.buttons.map((b) => b.id) ?? [] }
