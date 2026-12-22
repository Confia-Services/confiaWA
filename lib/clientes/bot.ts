// Client bot: registration, order, dispatch as the client sees it, the relay with her pro and the close (spec
// claude/confia-cliente-spec-v1.md §2.1–2.12; hitos 3–5).
//
// The flow is "ask for what is missing": `next()` looks at the session context and asks the first question that
// has no answer yet (service → zone → address → path → day/hour → notes → summary). Editing a field only clears it
// and calls next() again. Dispatch itself lives in lib/despacho; this bot starts it when the order is placed and
// answers the client while it runs (alternatives, preferred pro unavailable, confirmed appointment, cancellation).
//
// All I/O goes through `BotDeps` so the whole conversation can be exercised in tests without WhatsApp or Supabase.

import type { Button, ListSection, Incoming } from '../whatsapp'
import type { ClientDb, JobCard, LastOrder, Service, SessionContext, Zone } from './db'
import { DISPATCH_IDS } from '../despacho/dispatcher'
import { parseRating, ratingSections, type ForwardResult } from '../relay/relay'
import { addDays, capitalize, dateInTz, formatDayLong, formatDayShort, formatHour, formatPrice, formatWhen, normalize, publicName } from './format'

// ---------------------------------------------------------------------------
// Dependencies
// ---------------------------------------------------------------------------

export interface Outbox {
  text(to: string, body: string): Promise<void>
  buttons(to: string, body: string, buttons: Button[]): Promise<void>
  list(to: string, body: string, buttonLabel: string, sections: ListSection[]): Promise<void>
}

export interface BotDeps {
  db: ClientDb
  wa: Outbox
  now(): Date
  /** Base URL of the catalog pages. Without it "Ver profesionales" is never offered (hito 6). */
  catalogBaseUrl?: string
  /** Internal alerts: new requests, help requests, late cancellations. */
  alertTeam?(text: string): Promise<void>
  /** Dispatch hooks (hito 4). Without them a request stays 'abierta' for the team to confirm by hand. */
  dispatch?: {
    start(requestId: string): Promise<void>
    resume(requestId: string, opts?: { dropPreferred?: boolean }): Promise<void>
    restart(requestId: string, requestedAt: string): Promise<void>
  }
  /** A message to a pro on the pros line (cancellation notice, §2.11). `to` is her wa_id (digits). */
  notifyPro?(to: string, text: string): Promise<void>
  /** The relay (hito 5): forwards what she writes inside her appointment to the pro. Without it, `cita` info is shown. */
  relay?: { fromClient(job: JobCard, m: Incoming): Promise<ForwardResult> }
}

// ---------------------------------------------------------------------------
// States and context
// ---------------------------------------------------------------------------

export const S = {
  nombre: 'cliente.nombre',
  consentimiento: 'cliente.consentimiento',
  inicio: 'cliente.inicio',                      // known client: lo mismo / otro servicio (§2.13)
  categoria: 'pedido.categoria',
  servicio: 'pedido.servicio',
  sector: 'pedido.sector',
  sinOferta: 'pedido.sin_oferta',
  direccion: 'pedido.direccion',
  camino: 'pedido.camino',
  dia: 'pedido.dia',
  diaOtra: 'pedido.dia_otra',
  hora: 'pedido.hora',
  notas: 'pedido.notas',
  resumen: 'pedido.resumen',
  cambiar: 'pedido.cambiar',
  despacho: 'despacho',
  despachoCancelar: 'despacho.cancelar',
  despachoAlternativas: 'despacho.alternativas', // set by the dispatcher (§2.9)
  despachoPreferida: 'despacho.preferida',       // set by the dispatcher (§2.9)
  cita: 'cita',                                  // set by the dispatcher on confirmation; relay lives here
  citaCancelar: 'cita.cancelar',
  cierreRating: 'cierre.rating',                 // set by the relay when the pro says listo
  cierreComentario: 'cierre.comentario',
  cierrePropina: 'cierre.propina',
  cierreProblema: 'cierre.problema',
  idle: 'idle',
} as const

type MenuItem = { id: string; title: string }

/** What lives in bot_sessions.context for a client. Optional = not answered yet. */
export type Ctx = {
  client_id?: string
  first_name?: string
  source_ref?: string
  category_id?: string
  category_name?: string
  service_id?: string
  service_slug?: string
  service_name?: string
  service_price?: number | null
  service_duration?: number
  service_advance?: boolean
  zone_id?: string
  zone_name?: string
  zone_slug?: string
  address_id?: string
  address_line?: string
  preferred_pro_id?: string
  preferred_pro_name?: string
  preferred_pro_slug?: string
  path?: 'auto' | 'catalog'
  catalog_shown?: boolean
  date?: string
  hour_page?: number
  requested_at?: string
  /** undefined = not asked; null = skipped. */
  notes?: string | null
  request_id?: string
  job_id?: string
  pro_name?: string
  menu?: MenuItem[]
}

const MAX_HOUR_ROWS = 9 // + "Más horas"
const DAYS_AHEAD = 7

/** Everything that belongs to one order; the client identity and the open request id stay. */
const CLEAR_ORDER: Partial<Ctx> = {
  source_ref: undefined,
  category_id: undefined, category_name: undefined,
  service_id: undefined, service_slug: undefined, service_name: undefined, service_price: undefined, service_duration: undefined, service_advance: undefined,
  zone_id: undefined, zone_name: undefined, zone_slug: undefined,
  address_id: undefined, address_line: undefined,
  preferred_pro_id: undefined, preferred_pro_name: undefined, preferred_pro_slug: undefined,
  path: undefined, catalog_shown: undefined,
  date: undefined, hour_page: undefined, requested_at: undefined,
  notes: undefined,
  menu: [],
}

// ---------------------------------------------------------------------------
// Copy (tú, Confía speaks as a company, intermediation language — CLAUDE.md §5b, §7)
// ---------------------------------------------------------------------------

const MSG = {
  welcome: '¡Hola! Soy Confía. Te ponemos en contacto con profesionales de belleza verificadas que van a tu casa. ¿Cómo te llamas?',
  nameFallback: 'Dime tu nombre, por favor (solo el nombre está bien).',
  consent: (name: string, termsUrl: string) =>
    `Mucho gusto, ${name}. Guardamos tu nombre, teléfono y dirección para coordinar tus citas, y tu conversación con la profesional pasa por Confía para seguridad de las dos partes.` +
    (termsUrl ? `\nTérminos: ${termsUrl}` : ''),
  consentInfo:
    'Usamos tus datos solo para coordinar tus citas: la profesional recibe tu nombre y tu dirección cuando confirma, nunca tu teléfono. Los mensajes pasan por Confía y se conservan un tiempo limitado por seguridad de las dos partes. Puedes pedir que borremos tus datos cuando quieras.',
  consentRequired: 'Para seguir necesitamos que aceptes. Si prefieres, escríbenos cuando quieras.',
  consentThanks: '¡Listo!',
  greetingKnown: (name: string) => `¡Hola de nuevo, ${name}! ¿Qué necesitas?`,
  greetingRepeat: (name: string, service: string, pro: string | null, zone: string) =>
    `¡Hola de nuevo, ${name}! La última vez pediste ${service}${pro ? ` con ${pro}` : ''} en ${zone}. ¿Qué necesitas?`,
  repeatPro: (pro: string) => `Perfecto: ${pro} otra vez, misma dirección. Solo falta el día y la hora.`,
  repeatNoPro: 'Perfecto: mismo servicio y misma dirección. Solo falta el día y la hora.',
  citaOnWay: (pro: string) => `${pro} va en camino.`,
  citaArrived: (pro: string) => `${pro} ya llegó.`,
  askCategory: '¿Qué servicio necesitas?',
  noCategories: 'Todavía no tenemos profesionales disponibles. Te avisamos en cuanto abramos.',
  askService: (category: string) => `${category}: ¿cuál?`,
  askZone: '¿En qué sector?',
  noZones: 'Todavía no tenemos zonas abiertas. Te avisamos en cuanto abramos.',
  proOtherZone: (pro: string, zone: string) => `${pro} atiende en ${zone}. Te asigno otra profesional disponible en tu sector.`,
  proNoService: (pro: string, service: string) => `${pro} no ofrece ${service}. Te asigno otra profesional disponible.`,
  noOffer: (category: string, zone: string) =>
    `Todavía no tenemos profesionales de ${category} en ${zone}. Te avisamos cuando las haya. ¿Quieres que te escribamos?`,
  noOfferNotify: 'Anotado. Te escribimos en cuanto abramos en tu sector.',
  askAddress: 'Dirección exacta: calle, edificio y apartamento. Si hay algo que la profesional deba saber para llegar (torre, portero), inclúyelo.',
  askAddressKnown: '¿A qué dirección?',
  addressFallback: 'Escribe la dirección completa, por favor: calle, edificio y apartamento.',
  askPath: (service: string, price: string) => `${service}, ${price}. ¿Cómo prefieres?`,
  catalogLink: (category: string, zone: string, url: string) =>
    `Aquí están las profesionales de ${category} en ${zone}: ${url}\nElige una y vuelves aquí con un toque. Si prefieres, te asigno la primera disponible.`,
  askDay: '¿Qué día?',
  askDayOther: 'Elige el día:',
  askHour: (day: string) => `¿A qué hora ${day}?`,
  noHours: (day: string, zone: string, days: string[]) =>
    days.length
      ? `${capitalize(day)} no hay disponibilidad en ${zone}. Los días con horas libres son: ${days.join(' · ')}.`
      : `${capitalize(day)} no hay disponibilidad en ${zone}, y en los próximos días tampoco. Nuestro equipo te escribe para ayudarte.`,
  askNotes: '¿Algo que la profesional deba saber? (ej. "es para una boda", "tengo las uñas muy cortas")',
  summary: (c: Ctx, when: string) => {
    const lines = [
      'Resumen de tu pedido:',
      `${c.service_name} · ${when} · ${c.zone_name} · ${formatPrice(c.service_price)}`,
      'Precio final, desplazamiento incluido. Pagas directo a la profesional al terminar.',
    ]
    if (c.preferred_pro_name) lines.push(`Con ${c.preferred_pro_name}.`)
    if (c.notes) lines.push(`Notas: ${c.notes}`)
    return lines.join('\n')
  },
  placed: 'Pedido. Buscamos tu profesional y te avisamos en unos minutos.',
  askChange: '¿Qué quieres cambiar?',
  inDispatch: (service: string, when: string | null) =>
    `Tu pedido de ${service}${when ? ` para ${when}` : ''} está en proceso. Te avisamos en cuanto confirme una profesional. Si quieres cancelarlo, escribe *cancelar*.`,
  confirmCancel: (service: string, when: string | null) => `¿Seguro que quieres cancelar tu pedido de ${service}${when ? ` para ${when}` : ''}?`,
  cancelled: 'Pedido cancelado. Cuando quieras, pides otro.',
  keep: 'Perfecto, seguimos buscando tu profesional.',
  abandoned: 'Listo, lo dejamos aquí. Cuando quieras pedir, escríbeme.',
  chooseFromMenu: 'Elige una opción de la lista, por favor.',
  chooseButton: 'Toca uno de los botones, por favor.',
  // dispatch (§2.9) and confirmed appointment (§2.11)
  rescheduled: (when: string) => `Perfecto: buscamos profesional para ${when}. Te aviso en cuanto confirme.`,
  searchingOther: 'Perfecto, buscamos otra profesional disponible para esa hora.',
  catalogAfterNo: (url: string) => `Aquí puedes elegir otra profesional: ${url}\nToca «Pedir con…» y volvemos aquí con tu hora.`,
  citaInfo: (pro: string, when: string) =>
    `Tu cita con ${pro} es ${when}. Para cancelarla escribe *cancelar*; para hablar con nuestro equipo, *ayuda*; para pedir otra cita, *pedir*.`,
  confirmCancelJob: (when: string, pro: string) => `¿Seguro que quieres cancelar tu cita de ${when} con ${pro}?`,
  jobCancelled: 'Cita cancelada. Cuando quieras, pides otra.',
  jobKept: 'Perfecto, tu cita sigue en pie.',
  helpRequested: 'Nuestro equipo te escribe en breve.',
  proCancelNotice: (when: string) => `La cita de ${when} fue cancelada por la clienta.`,
  // relay (§2.10)
  relayBlocked: 'Por seguridad, las conversaciones se mantienen aquí. Si necesitas algo urgente, escribe *ayuda*.',
  relayUnsupported: 'Por aquí puedo pasarle a la profesional texto, fotos, audios, videos y tu ubicación.',
  // close (§2.12)
  rateAgain: (pro: string) => `¿Cómo te fue con ${pro}? Califica del 1 al 5.`,
  rateLabel: 'Calificar',
  askComment: (pro: string) => `¡Gracias! ¿Quieres dejarle un comentario a ${pro}? Escríbelo o pulsa Omitir.`,
  closed: (pro: string) =>
    `Listo. Si quieres dejarle propina a ${pro}, escribe *cuenta* y te paso sus datos. Tienes 7 días de garantía: si algo no quedó bien, escribe *problema*.`,
  payout: (pro: string, a: { bank: string; accountType: string | null; accountNumber: string; holderName: string }) =>
    `Datos de ${pro} para la propina:\n${a.bank}${a.accountType ? ` · ${a.accountType}` : ''} · ${a.accountNumber}\nTitular: ${a.holderName}\nSi le dejas propina, dime el monto para anotarlo.`,
  noPayout: (pro: string) => `${pro} todavía no registró una cuenta para propinas. Puedes dársela en efectivo.`,
  tipNoted: (amount: string, pro: string) => `¡Gracias! Anotado: ${amount} para ${pro.replace(/\.$/, "")}.`,
  askProblem: 'Cuéntame qué pasó.',
  problemOpened: 'Nuestro equipo lo revisa y te escribe hoy.',
  problemExpired: 'La garantía de 7 días de esa cita ya venció. Si quieres, escribe *ayuda* y nuestro equipo te escribe.',
  problemAlready: 'Ya tenemos tu reclamo abierto; nuestro equipo te escribe hoy.',
  noRecentJob: 'No encuentro una cita reciente tuya. Si necesitas algo, escribe *ayuda*.',
}

const BTN = {
  accept: { id: 'consent:ok', title: 'Acepto' },
  moreInfo: { id: 'consent:info', title: 'Más información' },
  notifyYes: { id: 'notify:yes', title: 'Sí, avísenme' },
  notifyOther: { id: 'notify:other', title: 'Ver otro servicio' },
  pathAuto: { id: 'path:auto', title: 'Primera disponible' },
  pathCatalog: { id: 'path:catalog', title: 'Ver profesionales' },
  today: { id: 'day:today', title: 'Hoy' },
  tomorrow: { id: 'day:tomorrow', title: 'Mañana' },
  otherDay: { id: 'day:other', title: 'Otra fecha' },
  retryDay: { id: 'day:retry', title: 'Elegir otro día' },
  skipNotes: { id: 'notes:skip', title: 'Omitir' },
  order: { id: 'order:go', title: 'Pedir' },
  change: { id: 'order:edit', title: 'Cambiar algo' },
  editService: { id: 'edit:service', title: 'Servicio' },
  editWhen: { id: 'edit:when', title: 'Día y hora' },
  editAddress: { id: 'edit:address', title: 'Dirección' },
  cancelYes: { id: 'cancel:yes', title: 'Sí, cancelar' },
  cancelNo: { id: 'cancel:no', title: 'No' },
  newAddress: { id: 'addr:new', title: 'Otra dirección' },
  skipComment: { id: 'comment:skip', title: 'Omitir' },
  repeat: { id: 'start:repeat', title: 'Lo mismo de antes' },
  other: { id: 'start:other', title: 'Otro servicio' },
}

// ---------------------------------------------------------------------------
// Entry points recognised in any message (deep links from the catalog, origin tags)
// ---------------------------------------------------------------------------

const DEEP_LINK = /^\s*quiero pedir\s+(.+?)\s+con\s+([a-z0-9][a-z0-9-]*)\s*[.!]*\s*$/i
const REF_TAG = /^\s*ref:([\w-]+)\s*$/i

export type EntryHint = { kind: 'pro'; serviceText: string; slug: string } | { kind: 'ref'; ref: string }

export function parseEntryHint(text: string): EntryHint | null {
  const link = DEEP_LINK.exec(text)
  if (link) return { kind: 'pro', serviceText: link[1].trim(), slug: link[2].toLowerCase() }
  const ref = REF_TAG.exec(text)
  if (ref) return { kind: 'ref', ref: ref[1] }
  return null
}

// ---------------------------------------------------------------------------
// Conversation helper
// ---------------------------------------------------------------------------

class Flow {
  ctx: Ctx
  state: string
  today: string

  constructor(readonly m: Incoming, readonly deps: BotDeps, state: string, ctx: Ctx) {
    this.state = state
    this.ctx = ctx
    this.today = dateInTz(deps.now())
  }

  get wa() { return this.m.from }
  get db() { return this.deps.db }

  async say(body: string) { await this.deps.wa.text(this.wa, body) }

  async buttons(state: string, body: string, buttons: Button[], patch: Partial<Ctx> = {}) {
    await this.set(state, { ...patch, menu: buttons.map((b) => ({ id: b.id, title: b.title })) })
    await this.deps.wa.buttons(this.wa, body, buttons)
  }

  async list(state: string, body: string, label: string, sections: ListSection[], patch: Partial<Ctx> = {}) {
    const menu = sections.flatMap((s) => s.rows.map((r) => ({ id: r.id, title: r.title })))
    await this.set(state, { ...patch, menu })
    await this.deps.wa.list(this.wa, body, label, sections)
  }

  /** Persists state + context. Keys set to undefined are removed from the context. */
  async set(state: string, patch: Partial<Ctx> = {}) {
    const next: Record<string, unknown> = { ...this.ctx }
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete next[k]
      else next[k] = v
    }
    this.ctx = next as Ctx
    this.state = state
    await this.db.saveSession(this.wa, state, this.ctx as SessionContext, this.ctx.client_id ?? null)
  }

  /** The id the user chose: a tapped button/row, the number of a menu entry, or a typed title. */
  choice(): string | null {
    if (this.m.replyId) return this.m.replyId
    const menu = this.ctx.menu ?? []
    const t = this.m.text
    if (/^\d{1,2}$/.test(t)) return menu[parseInt(t, 10) - 1]?.id ?? null
    const n = normalize(t)
    return menu.find((o) => normalize(o.title) === n)?.id ?? null
  }

  setting(key: string, fallback: string): Promise<string> {
    return this.db.settings().then((s) => {
      const v = s[key]
      return typeof v === 'string' && v !== '' ? v : typeof v === 'number' ? String(v) : fallback
    })
  }
}

// ---------------------------------------------------------------------------
// Questions
// ---------------------------------------------------------------------------

async function askCategory(f: Flow) {
  const cats = await f.db.menuCategories()
  if (cats.length === 0) {
    await f.set(S.idle, {})
    await f.say(MSG.noCategories)
    return
  }
  await f.list(S.categoria, MSG.askCategory, 'Ver servicios', [{ rows: cats.map((c) => ({ id: `cat:${c.id}`, title: c.name })) }])
}

function serviceFields(s: Service): Partial<Ctx> {
  return {
    category_id: s.categoryId,
    category_name: s.categoryName,
    service_id: s.id,
    service_slug: s.slug,
    service_name: s.name,
    service_price: s.price,
    service_duration: s.durationMin,
    service_advance: s.requiresAdvance,
  }
}

async function askService(f: Flow) {
  const services = await f.db.servicesOf(f.ctx.category_id!)
  if (services.length === 0) {
    await askCategory(f)
    return
  }
  if (services.length === 1) {
    await f.set(f.state, serviceFields(services[0]))
    await next(f)
    return
  }
  await f.list(S.servicio, MSG.askService(f.ctx.category_name ?? ''), 'Ver opciones', [
    { rows: services.map((s) => ({ id: `svc:${s.id}`, title: s.name, description: `${formatPrice(s.price)} · ${s.durationMin} min` })) },
  ])
}

async function askZone(f: Flow) {
  const zones = await f.db.zones()
  if (zones.length === 0) {
    await f.set(S.idle, {})
    await f.say(MSG.noZones)
    return
  }
  const cities = [...new Set(zones.map((z) => z.city))]
  const sections: ListSection[] = cities.map((city) => ({
    ...(cities.length > 1 ? { title: city } : {}),
    rows: zones.filter((z) => z.city === city).map((z) => ({ id: `zone:${z.id}`, title: z.name })),
  }))
  await f.list(S.sector, MSG.askZone, 'Ver sectores', sections)
}

async function askAddress(f: Flow) {
  const saved = (await f.db.addresses(f.ctx.client_id!)).filter((a) => a.zoneId === f.ctx.zone_id)
  if (saved.length === 0) {
    await f.set(S.direccion, { menu: [] })
    await f.say(MSG.askAddress)
    return
  }
  const rows = saved.slice(0, 9).map((a) => ({ id: `addr:${a.id}`, title: a.label, description: a.line }))
  rows.push({ id: BTN.newAddress.id, title: BTN.newAddress.title, description: '' })
  await f.list(S.direccion, MSG.askAddressKnown, 'Ver direcciones', [{ rows }])
}

async function askPath(f: Flow) {
  const url = f.deps.catalogBaseUrl
  const enabled = !!url && (await f.db.catalogEnabled(f.ctx.zone_id!, f.ctx.service_id!))
  if (!enabled) {
    await f.set(f.state, { path: 'auto' })
    await next(f)
    return
  }
  await f.buttons(S.camino, MSG.askPath(f.ctx.service_name ?? '', formatPrice(f.ctx.service_price)), [BTN.pathAuto, BTN.pathCatalog])
}

function catalogUrl(f: Flow): string {
  const base = (f.deps.catalogBaseUrl ?? '').replace(/\/$/, '')
  const q = new URLSearchParams()
  if (f.ctx.service_slug) q.set('servicio', f.ctx.service_slug)
  if (f.ctx.zone_slug) q.set('zona', f.ctx.zone_slug)
  return `${base}/pros?${q.toString()}`
}

async function askDay(f: Flow) {
  const buttons: Button[] = f.ctx.service_advance ? [BTN.tomorrow, BTN.otherDay] : [BTN.today, BTN.tomorrow, BTN.otherDay]
  await f.buttons(S.dia, MSG.askDay, buttons, { date: undefined, hour_page: undefined })
}

async function askOtherDay(f: Flow) {
  const first = f.ctx.service_advance ? 1 : 0
  const rows = []
  for (let i = first; i < first + DAYS_AHEAD; i++) {
    const d = addDays(f.today, i)
    rows.push({ id: `day:${d}`, title: capitalize(formatDayShort(d, f.today)) })
  }
  await f.list(S.diaOtra, MSG.askDayOther, 'Ver días', [{ rows }])
}

async function askHour(f: Flow, date: string, page: number) {
  const starts = await f.db.availableStarts(f.ctx.zone_id!, f.ctx.service_id!, date, f.ctx.preferred_pro_id ?? null)
  if (starts.length === 0) {
    const days = (await f.db.bookableDays(f.ctx.zone_id!, f.ctx.service_id!, f.today, DAYS_AHEAD, f.ctx.preferred_pro_id ?? null))
      .filter((d) => d !== date && (!f.ctx.service_advance || d !== f.today))
      .slice(0, 3)
      .map((d) => formatDayLong(d, f.today))
    await f.buttons(S.dia, MSG.noHours(formatDayLong(date, f.today), f.ctx.zone_name ?? '', days), [BTN.retryDay], { date: undefined })
    return
  }
  const from = page * MAX_HOUR_ROWS
  const slice = starts.slice(from, from + MAX_HOUR_ROWS)
  const rows = slice.map((iso) => ({ id: `hour:${iso}`, title: formatHour(iso) }))
  if (starts.length > from + MAX_HOUR_ROWS) rows.push({ id: 'hour:more', title: 'Más horas' })
  await f.list(S.hora, MSG.askHour(formatDayLong(date, f.today)), 'Ver horas', [{ rows }], { date, hour_page: page })
}

async function askNotes(f: Flow) {
  await f.buttons(S.notas, MSG.askNotes, [BTN.skipNotes])
}

async function showSummary(f: Flow) {
  await f.buttons(S.resumen, MSG.summary(f.ctx, formatWhen(f.ctx.requested_at!, f.today)), [BTN.order, BTN.change])
}

/** Asks the first thing the order still lacks. */
async function next(f: Flow) {
  const c = f.ctx
  if (!c.service_id) return c.category_id ? askService(f) : askCategory(f)
  if (!c.zone_id) return askZone(f)
  if (!c.address_id) return askAddress(f)
  if (!c.path && !c.preferred_pro_id) return askPath(f)
  if (!c.requested_at) return askDay(f)
  if (c.notes === undefined) return askNotes(f)
  return showSummary(f)
}

// ---------------------------------------------------------------------------
// Deep link: "Quiero pedir {servicio} con {slug}" from the catalog page
// ---------------------------------------------------------------------------

async function applyEntryHint(f: Flow, hint: EntryHint): Promise<Partial<Ctx>> {
  if (hint.kind === 'ref') return { source_ref: hint.ref }
  const pro = await f.db.proBySlug(hint.slug)
  if (!pro) return {}
  const patch: Partial<Ctx> = {
    source_ref: `pro:${pro.slug}`,
    preferred_pro_id: pro.id,
    preferred_pro_name: publicName(pro.displayName),
    preferred_pro_slug: pro.slug,
  }
  const service = await f.db.findService(hint.serviceText)
  if (service && (await f.db.proOffersService(pro.id, service.id))) Object.assign(patch, serviceFields(service))
  return patch
}

/** Drops the preferred pro when the chosen zone or service no longer fits her. */
async function reconcilePreferredPro(f: Flow): Promise<void> {
  const c = f.ctx
  if (!c.preferred_pro_id) return
  const pro = await f.db.proBySlug(c.preferred_pro_slug ?? '')
  const name = c.preferred_pro_name ?? 'La profesional'
  const drop = { preferred_pro_id: undefined, preferred_pro_name: undefined, preferred_pro_slug: undefined }
  if (!pro) {
    await f.set(f.state, drop)
    return
  }
  if (c.zone_id && pro.zoneId !== c.zone_id) {
    await f.set(f.state, drop)
    await f.say(MSG.proOtherZone(name, (await f.db.zones()).find((z) => z.id === pro.zoneId)?.name ?? 'otro sector'))
    return
  }
  if (c.service_id && !(await f.db.proOffersService(pro.id, c.service_id))) {
    await f.set(f.state, drop)
    await f.say(MSG.proNoService(name, c.service_name ?? 'ese servicio'))
  }
}

// ---------------------------------------------------------------------------
// Handlers per state
// ---------------------------------------------------------------------------

async function sendConsent(f: Flow) {
  const terms = await f.setting('terms_url', '')
  await f.buttons(S.consentimiento, MSG.consent(f.ctx.first_name ?? '', terms), [BTN.accept, BTN.moreInfo])
}

async function onName(f: Flow) {
  const name = f.m.text.replace(/\s+/g, ' ').trim()
  if (name.length < 2 || name.length > 40 || /^\d+$/.test(name)) {
    await f.say(MSG.nameFallback)
    return
  }
  await f.set(S.consentimiento, { first_name: capitalize(name) })
  await sendConsent(f)
}

async function onConsent(f: Flow) {
  const id = f.choice() ?? (normalize(f.m.text) === 'acepto' ? BTN.accept.id : null)
  if (id === BTN.accept.id) {
    const version = await f.setting('consent_version', 'v1')
    const client = await f.db.createClient(f.wa, f.ctx.first_name ?? 'Cliente', version)
    await f.set(f.state, { client_id: client.id })
    await f.say(MSG.consentThanks)
    await next(f)
    return
  }
  if (id === BTN.moreInfo.id) {
    await f.say(MSG.consentInfo)
    await sendConsent(f)
    return
  }
  await f.say(MSG.consentRequired)
  await sendConsent(f)
}

async function onCategory(f: Flow) {
  const id = f.choice()
  if (!id?.startsWith('cat:')) {
    await f.say(MSG.chooseFromMenu)
    return askCategory(f)
  }
  const cat = (f.ctx.menu ?? []).find((m) => m.id === id)
  await f.set(f.state, { category_id: id.slice(4), category_name: cat?.title ?? '', menu: [] })
  await askService(f)
}

async function onService(f: Flow) {
  const id = f.choice()
  const services = await f.db.servicesOf(f.ctx.category_id!)
  const s = id?.startsWith('svc:') ? services.find((x) => x.id === id.slice(4)) : undefined
  if (!s) {
    await f.say(MSG.chooseFromMenu)
    return askService(f)
  }
  await f.set(f.state, { ...serviceFields(s), menu: [] })
  await reconcilePreferredPro(f)
  await next(f)
}

async function onZone(f: Flow) {
  const id = f.choice()
  const zones = await f.db.zones()
  const z: Zone | undefined = id?.startsWith('zone:') ? zones.find((x) => x.id === id.slice(5)) : undefined
  if (!z) {
    await f.say(MSG.chooseFromMenu)
    return askZone(f)
  }
  await f.set(f.state, { zone_id: z.id, zone_name: z.name, zone_slug: z.slug, menu: [] })
  await reconcilePreferredPro(f)
  if ((await f.db.offerPros(z.id, f.ctx.service_id!)) === 0) {
    await f.buttons(S.sinOferta, MSG.noOffer(f.ctx.category_name ?? 'ese servicio', z.name), [BTN.notifyYes, BTN.notifyOther])
    return
  }
  await next(f)
}

async function onNoOffer(f: Flow) {
  const id = f.choice()
  if (id !== BTN.notifyYes.id && id !== BTN.notifyOther.id) {
    await f.say(MSG.chooseButton)
    return
  }
  await f.db.createRequest({
    clientId: f.ctx.client_id!,
    serviceId: f.ctx.service_id!,
    zoneId: f.ctx.zone_id!,
    addressId: null,
    requestedAt: null,
    notes: null,
    status: 'sin_oferta',
    preferredProId: null,
    sourceRef: f.ctx.source_ref ?? null,
    notifyWhenOpen: id === BTN.notifyYes.id,
  })
  if (id === BTN.notifyYes.id) {
    await f.set(S.idle, { menu: [] })
    await f.say(MSG.noOfferNotify)
    return
  }
  await f.set(f.state, { ...CLEAR_ORDER, source_ref: f.ctx.source_ref })
  await askCategory(f)
}

async function onAddress(f: Flow) {
  const id = f.choice()
  if (id === BTN.newAddress.id) {
    await f.set(f.state, { menu: [] })
    await f.say(MSG.askAddress)
    return
  }
  if (id?.startsWith('addr:')) {
    const a = (await f.db.addresses(f.ctx.client_id!)).find((x) => x.id === id.slice(5))
    if (a) {
      await f.set(f.state, { address_id: a.id, address_line: a.line, menu: [] })
      return next(f)
    }
  }
  if ((f.ctx.menu ?? []).length > 0 && !f.m.replyId) {
    // A list was offered and she typed something: a typed address is fine, a stray word is not.
    if (f.m.text.length < 8) {
      await f.say(MSG.chooseFromMenu)
      return
    }
  }
  const line = f.m.text.replace(/\s+/g, ' ').trim()
  if (line.length < 8) {
    await f.say(MSG.addressFallback)
    return
  }
  const a = await f.db.createAddress(f.ctx.client_id!, f.ctx.zone_id!, line)
  await f.set(f.state, { address_id: a.id, address_line: a.line, menu: [] })
  await next(f)
}

async function onPath(f: Flow) {
  const hint = parseEntryHint(f.m.text)
  if (hint?.kind === 'pro') {
    const patch = await applyEntryHint(f, hint)
    if (patch.preferred_pro_id) {
      await f.set(f.state, { ...patch, requested_at: undefined, date: undefined, menu: [] })
      await reconcilePreferredPro(f)
      return next(f)
    }
  }
  const id = f.choice()
  if (id === BTN.pathAuto.id) {
    await f.set(f.state, { path: 'auto', menu: [] })
    return next(f)
  }
  if (id === BTN.pathCatalog.id) {
    await f.say(MSG.catalogLink(f.ctx.category_name ?? '', f.ctx.zone_name ?? '', catalogUrl(f)))
    await f.buttons(S.camino, '¿Prefieres que te asigne la primera disponible?', [BTN.pathAuto], { catalog_shown: true })
    return
  }
  await f.say(MSG.chooseButton)
}

async function onDay(f: Flow) {
  const id = f.choice()
  if (id === BTN.retryDay.id) return askDay(f)
  if (id === BTN.otherDay.id) return askOtherDay(f)
  if (id === BTN.today.id && !f.ctx.service_advance) return askHour(f, f.today, 0)
  if (id === BTN.tomorrow.id) return askHour(f, addDays(f.today, 1), 0)
  if (id?.startsWith('day:') && /^\d{4}-\d{2}-\d{2}$/.test(id.slice(4))) return askHour(f, id.slice(4), 0)
  await f.say(MSG.chooseButton)
  await askDay(f)
}

async function onHour(f: Flow) {
  const id = f.choice()
  if (id === 'hour:more') return askHour(f, f.ctx.date!, (f.ctx.hour_page ?? 0) + 1)
  if (id?.startsWith('hour:')) {
    const iso = id.slice(5)
    // Re-check: availability can change between the list and the tap.
    const still = await f.db.availableStarts(f.ctx.zone_id!, f.ctx.service_id!, f.ctx.date!, f.ctx.preferred_pro_id ?? null)
    if (!still.includes(iso)) return askHour(f, f.ctx.date!, 0)
    await f.set(f.state, { requested_at: iso, menu: [] })
    return next(f)
  }
  await f.say(MSG.chooseFromMenu)
  await askHour(f, f.ctx.date!, f.ctx.hour_page ?? 0)
}

async function onNotes(f: Flow) {
  const id = f.choice()
  const skip = id === BTN.skipNotes.id || normalize(f.m.text) === 'omitir' || normalize(f.m.text) === 'no'
  const notes = skip ? null : f.m.text.trim().slice(0, 300)
  if (!skip && notes!.length === 0) {
    await f.say(MSG.chooseButton)
    return
  }
  await f.set(f.state, { notes, menu: [] })
  await next(f)
}

async function placeOrder(f: Flow) {
  const c = f.ctx
  const id = await f.db.createRequest({
    clientId: c.client_id!,
    serviceId: c.service_id!,
    zoneId: c.zone_id!,
    addressId: c.address_id!,
    requestedAt: c.requested_at!,
    notes: c.notes ?? null,
    status: 'abierta',
    preferredProId: c.preferred_pro_id ?? null,
    sourceRef: c.source_ref ?? null,
    notifyWhenOpen: false,
  })
  await f.set(S.despacho, { ...CLEAR_ORDER, request_id: id })
  await f.say(MSG.placed)
  if (f.deps.alertTeam) {
    const when = formatWhen(c.requested_at!, f.today)
    const who = c.preferred_pro_name ? ` · con ${c.preferred_pro_name}` : ''
    await f.deps.alertTeam(
      `Nuevo pedido: ${c.service_name} · ${when} · ${c.zone_name}${who}\n${c.first_name} · ${c.address_line}${c.notes ? `\nNotas: ${c.notes}` : ''}\nrequest ${id}`,
    )
  }
  if (f.deps.dispatch) await f.deps.dispatch.start(id)
}

async function onSummary(f: Flow) {
  const id = f.choice()
  if (id === BTN.order.id) return placeOrder(f)
  if (id === BTN.change.id) return f.buttons(S.cambiar, MSG.askChange, [BTN.editService, BTN.editWhen, BTN.editAddress])
  await f.say(MSG.chooseButton)
  await showSummary(f)
}

async function onChange(f: Flow) {
  const id = f.choice()
  const clearWhen = { date: undefined, hour_page: undefined, requested_at: undefined }
  if (id === BTN.editService.id) {
    await f.set(f.state, { ...clearWhen, category_id: undefined, category_name: undefined, service_id: undefined, service_name: undefined, service_price: undefined, service_duration: undefined, service_advance: undefined, menu: [] })
    return next(f)
  }
  if (id === BTN.editWhen.id) {
    await f.set(f.state, { ...clearWhen, menu: [] })
    return next(f)
  }
  if (id === BTN.editAddress.id) {
    await f.set(f.state, { ...clearWhen, zone_id: undefined, zone_name: undefined, zone_slug: undefined, address_id: undefined, address_line: undefined, menu: [] })
    return next(f)
  }
  await f.say(MSG.chooseButton)
}

async function describeOpen(f: Flow): Promise<{ service: string; when: string | null } | null> {
  const open = await f.db.openRequest(f.ctx.client_id!)
  if (!open) return null
  return { service: open.serviceName, when: open.requestedAt ? formatWhen(open.requestedAt, f.today) : null }
}

async function onDispatch(f: Flow) {
  const open = await describeOpen(f)
  if (!open) {
    // The request was resolved while she was quiet: confirmed (→ cita) or closed (→ start afresh).
    if (await f.db.activeJob(f.ctx.client_id!)) {
      await f.set(S.cita, { ...CLEAR_ORDER, request_id: undefined })
      return onCita(f)
    }
    await f.set(S.idle, { ...CLEAR_ORDER, request_id: undefined })
    return startOrder(f)
  }
  if (normalize(f.m.text) === 'cancelar') {
    await f.buttons(S.despachoCancelar, MSG.confirmCancel(open.service, open.when), [BTN.cancelYes, BTN.cancelNo])
    return
  }
  await f.say(MSG.inDispatch(open.service, open.when))
}

async function onDispatchCancel(f: Flow) {
  const id = f.choice()
  if (id === BTN.cancelYes.id) {
    const open = await f.db.openRequest(f.ctx.client_id!)
    if (open) await f.db.cancelRequest(open.id)
    await f.set(S.idle, { ...CLEAR_ORDER, request_id: undefined })
    await f.say(MSG.cancelled)
    return
  }
  await f.set(S.despacho, { menu: [] })
  await f.say(MSG.keep)
}

async function cancelOpenRequest(f: Flow) {
  const open = await f.db.openRequest(f.ctx.client_id!)
  if (open) await f.db.cancelRequest(open.id)
  await f.set(S.idle, { ...CLEAR_ORDER, request_id: undefined })
  await f.say(MSG.cancelled)
}

/** The dispatcher offered other starts (§2.9): a row, "Mantener mi hora" or "Cancelar pedido". */
async function onAlternatives(f: Flow) {
  const id = f.choice()
  const requestId = f.ctx.request_id
  if (id === DISPATCH_IDS.altCancel || normalize(f.m.text) === 'cancelar') return cancelOpenRequest(f)
  if (id === DISPATCH_IDS.altKeep) {
    await f.set(S.despacho, { menu: [] })
    await f.say(MSG.keep)
    return
  }
  if (id?.startsWith(DISPATCH_IDS.altPrefix) && requestId) {
    const iso = id.slice(DISPATCH_IDS.altPrefix.length)
    await f.set(S.despacho, { menu: [] })
    await f.say(MSG.rescheduled(formatWhen(iso, f.today)))
    if (f.deps.dispatch) await f.deps.dispatch.restart(requestId, iso)
    return
  }
  await f.say(MSG.chooseFromMenu)
}

/** Her preferred pro said no (§2.9): another pro, the catalog, or cancel. */
async function onPreferred(f: Flow) {
  const id = f.choice()
  const requestId = f.ctx.request_id
  if (id === DISPATCH_IDS.cancelYes || normalize(f.m.text) === 'cancelar') return cancelOpenRequest(f)
  if (id === DISPATCH_IDS.prefAny && requestId) {
    await f.set(S.despacho, { menu: [] })
    await f.say(MSG.searchingOther)
    if (f.deps.dispatch) await f.deps.dispatch.resume(requestId, { dropPreferred: true })
    return
  }
  if (id === DISPATCH_IDS.prefCatalog && f.deps.catalogBaseUrl) {
    const url = catalogUrl(f)
    const open = await f.db.openRequest(f.ctx.client_id!)
    if (open) await f.db.cancelRequest(open.id)
    await f.set(S.idle, { ...CLEAR_ORDER, request_id: undefined })
    await f.say(MSG.catalogAfterNo(url))
    return
  }
  await f.say(MSG.chooseButton)
}

/**
 * A confirmed appointment (§2.10): `cita` shows it, `cancelar`, `ayuda` and `pedir` are commands; anything else
 * (text, photo, audio, location) goes to the pro through the relay with her name in front.
 */
async function onCita(f: Flow) {
  const job = await f.db.activeJob(f.ctx.client_id!)
  if (!job) {
    await f.set(S.idle, { ...CLEAR_ORDER, job_id: undefined })
    return startOrder(f)
  }
  if (job.status === 'esperando_cliente') return askRating(f, job)
  const t = normalize(f.m.text)
  const when = formatWhen(job.scheduledAt, f.today)
  const pro = publicName(job.proName)
  if (t === 'cita' || t === 'mi cita') {
    const progress = job.arrivedAt ? ` ${MSG.citaArrived(pro)}` : job.onWayAt ? ` ${MSG.citaOnWay(pro)}` : ''
    await f.say(MSG.citaInfo(pro, when) + progress)
    return
  }
  if (t === 'cancelar') {
    await f.buttons(S.citaCancelar, MSG.confirmCancelJob(when, pro), [BTN.cancelYes, BTN.cancelNo], { job_id: job.jobId })
    return
  }
  if (t === 'ayuda') {
    if (f.deps.alertTeam) await f.deps.alertTeam(`Ayuda: ${f.ctx.first_name ?? ''} (wa ${f.wa}) · cita ${when} con ${pro}\njob ${job.jobId}`)
    await f.say(MSG.helpRequested)
    return
  }
  if (t === 'pedir' || t === 'otra cita' || t === 'nuevo pedido') {
    await f.set(S.idle, { ...CLEAR_ORDER, job_id: undefined })
    return startOrder(f)
  }
  if (!f.deps.relay) {
    await f.say(MSG.citaInfo(pro, when))
    return
  }
  const r = await f.deps.relay.fromClient(job, f.m)
  if (r.kind === 'blocked') await f.say(MSG.relayBlocked)
  else if (r.kind === 'unsupported') await f.say(MSG.relayUnsupported)
}

// ---------------------------------------------------------------------------
// Close (§2.12): rating → comment → tip / problem
// ---------------------------------------------------------------------------

async function askRating(f: Flow, job: JobCard) {
  const pro = publicName(job.proName)
  await f.list(S.cierreRating, MSG.rateAgain(pro), MSG.rateLabel, ratingSections(), { ...CLEAR_ORDER, job_id: job.jobId, pro_name: pro })
}

async function onRating(f: Flow) {
  const t = normalize(f.m.text)
  const jobId = f.ctx.job_id
  const pro = f.ctx.pro_name ?? 'la profesional'
  if (t === 'ayuda') return onHelp(f)
  const score = parseRating(f.choice(), f.m.text)
  if (!score || !jobId) {
    await f.list(S.cierreRating, MSG.rateAgain(pro), MSG.rateLabel, ratingSections())
    return
  }
  await f.db.ratePro(jobId, score)
  if (score <= 2 && f.deps.alertTeam) {
    await f.deps.alertTeam(`QC: ${f.ctx.first_name ?? ''} calificó ${score}/5 a ${pro}\njob ${jobId}`)
  }
  await f.buttons(S.cierreComentario, MSG.askComment(pro), [BTN.skipComment])
}

async function onComment(f: Flow) {
  const pro = f.ctx.pro_name ?? 'la profesional'
  const text = f.m.text.trim()
  if (f.choice() !== BTN.skipComment.id && text && normalize(text) !== 'omitir' && f.ctx.job_id) {
    await f.db.commentRating(f.ctx.job_id, text)
  }
  await f.set(S.idle, { ...CLEAR_ORDER, job_id: undefined, pro_name: undefined })
  await f.say(MSG.closed(pro))
}

/** `cuenta`: the pro's account for a tip (§2.12). Returns false when there is no recent job to tip. */
async function onCuenta(f: Flow): Promise<boolean> {
  const job = await f.db.recentJob(f.ctx.client_id!)
  if (!job) return false
  const pro = publicName(job.proName)
  const account = await f.db.payoutAccount(job.proId)
  if (!account) {
    await f.set(S.idle)
    await f.say(MSG.noPayout(pro))
    return true
  }
  await f.set(S.cierrePropina, { job_id: job.jobId, pro_name: pro })
  await f.say(MSG.payout(pro, account))
  return true
}

async function onTip(f: Flow) {
  const amount = parseAmount(f.m.text)
  const jobId = f.ctx.job_id
  const pro = f.ctx.pro_name ?? 'la profesional'
  await f.set(S.idle, { job_id: undefined, pro_name: undefined })
  if (amount && jobId) {
    await f.db.declareTip(jobId, amount)
    await f.say(MSG.tipNoted(formatPrice(amount), pro))
    return
  }
  // Not an amount: treat it as a fresh message.
  return handleClientMessage(f.m, f.deps)
}

/** `problema`: a dispute inside the guarantee (§2.12). Returns false when there is no recent job. */
async function onProblema(f: Flow): Promise<boolean> {
  const job = await f.db.recentJob(f.ctx.client_id!)
  if (!job) return false
  await f.set(S.cierreProblema, { job_id: job.jobId, pro_name: publicName(job.proName) })
  await f.say(MSG.askProblem)
  return true
}

async function onProblemReason(f: Flow) {
  const reason = f.m.text.trim()
  const jobId = f.ctx.job_id
  const pro = f.ctx.pro_name ?? 'la profesional'
  if (!reason) {
    await f.say(MSG.askProblem)
    return
  }
  await f.set(S.idle, { job_id: undefined, pro_name: undefined })
  const outcome = jobId ? await f.db.openDispute(jobId, reason) : 'not_closed'
  if (outcome === 'expired') {
    await f.say(MSG.problemExpired)
    return
  }
  if (outcome === 'already') {
    await f.say(MSG.problemAlready)
    return
  }
  // 'ok', or a job not closed yet: the team hears about it either way.
  if (f.deps.alertTeam) await f.deps.alertTeam(`Problema (${outcome}): ${f.ctx.first_name ?? ''} · ${pro}\n${reason}\njob ${jobId ?? '?'}`)
  await f.say(MSG.problemOpened)
}

async function onHelp(f: Flow) {
  if (f.deps.alertTeam) await f.deps.alertTeam(`Ayuda: ${f.ctx.first_name ?? ''} (wa ${f.wa}) · estado ${f.state}\n${f.m.text}`)
  await f.say(MSG.helpRequested)
}

/** "200", "RD$200", "200 pesos", "1,500" → 200 / 1500; null otherwise. */
function parseAmount(text: string): number | null {
  const m = /^\s*(?:rd\$?|\$)?\s*(\d{1,3}(?:[.,]\d{3})*|\d+)(?:[.,]\d{1,2})?\s*(?:pesos|rd\$?)?\s*$/i.exec(text)
  if (!m) return null
  const n = parseInt(m[1].replace(/[.,]/g, ''), 10)
  return n > 0 ? n : null
}

async function onCitaCancel(f: Flow) {
  if (f.choice() === BTN.cancelYes.id) {
    const job = await f.db.activeJob(f.ctx.client_id!)
    if (job) {
      const r = await f.db.cancelJobByClient(job.jobId)
      if (r && f.deps.notifyPro) await f.deps.notifyPro(r.proPhone.replace(/^\+/, ''), MSG.proCancelNotice(formatWhen(r.scheduledAt, f.today)))
      if (r?.late && f.deps.alertTeam) {
        await f.deps.alertTeam(`Cancelación tardía: ${f.ctx.first_name ?? ''} · cita ${formatWhen(job.scheduledAt, f.today)} con ${publicName(job.proName)}\njob ${job.jobId}`)
      }
    }
    await f.set(S.idle, { ...CLEAR_ORDER, job_id: undefined })
    await f.say(MSG.jobCancelled)
    return
  }
  await f.set(S.cita, { menu: [] })
  await f.say(MSG.jobKept)
}

/**
 * A known client starts (or restarts) an order. With nothing prefilled and a past order, she gets "Lo mismo de antes" /
 * "Otro servicio" (§2.13); otherwise greeting, then the first missing question.
 */
async function startOrder(f: Flow) {
  const name = f.ctx.first_name ?? ''
  const prefilled = !!(f.ctx.service_id || f.ctx.preferred_pro_id || f.ctx.category_id)
  const last = prefilled ? null : await f.db.lastOrder(f.ctx.client_id!)
  if (!last) {
    await f.say(MSG.greetingKnown(name))
    await next(f)
    return
  }
  const pro = last.pro ? publicName(last.pro.displayName) : null
  await f.buttons(S.inicio, MSG.greetingRepeat(name, last.service.name, pro, last.zoneName), [BTN.repeat, BTN.other])
}

function repeatFields(last: LastOrder): Partial<Ctx> {
  return {
    ...serviceFields(last.service),
    zone_id: last.zoneId, zone_name: last.zoneName, zone_slug: last.zoneSlug,
    address_id: last.addressId ?? undefined, address_line: last.addressLine ?? undefined,
    preferred_pro_id: last.pro?.id, preferred_pro_name: last.pro ? publicName(last.pro.displayName) : undefined, preferred_pro_slug: last.pro?.slug,
    path: 'auto',
    source_ref: 'repeat',
  }
}

async function onStart(f: Flow) {
  const choice = f.choice()
  if (choice === BTN.repeat.id) {
    const last = await f.db.lastOrder(f.ctx.client_id!)
    if (!last) {
      await f.set(S.idle, CLEAR_ORDER)
      return next(f)
    }
    await f.set(S.idle, repeatFields(last))
    await reconcilePreferredPro(f)
    await f.say(f.ctx.preferred_pro_name ? MSG.repeatPro(f.ctx.preferred_pro_name) : MSG.repeatNoPro)
    return next(f)
  }
  // "Otro servicio", or anything typed: the regular order from the top
  await f.set(S.idle, CLEAR_ORDER)
  return next(f)
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

const ORDER_STATES = new Set<string>([S.categoria, S.servicio, S.sector, S.sinOferta, S.direccion, S.camino, S.dia, S.diaOtra, S.hora, S.notas, S.resumen, S.cambiar])

export async function handleClientMessage(m: Incoming, deps: BotDeps): Promise<void> {
  const session = await deps.db.getSession(m.from)
  const fresh = !session || session.state === S.idle

  if (fresh) {
    const f = new Flow(m, deps, S.idle, {})
    const client = await deps.db.findClientByWa(m.from)
    const hint = parseEntryHint(m.text)
    const prefill = hint ? await applyEntryHint(f, hint) : {}

    if (!client) {
      await f.set(S.nombre, prefill)
      await f.say(MSG.welcome)
      return
    }

    f.ctx = { ...prefill, client_id: client.id, first_name: client.firstName }
    if (!client.consentAt) {
      await f.set(S.consentimiento)
      await sendConsent(f)
      return
    }

    const open = await deps.db.openRequest(client.id)
    if (open) {
      await f.set(S.despacho, { request_id: open.id })
      return onDispatch(f)
    }
    const job = await deps.db.activeJob(client.id)
    if (job) {
      await f.set(S.cita, { job_id: job.jobId })
      return onCita(f)
    }
    const cmd = normalize(m.text)
    if (cmd === 'cuenta' || cmd === 'propina') {
      if (await onCuenta(f)) return
      await f.say(MSG.noRecentJob)
      return
    }
    if (cmd === 'problema' || cmd === 'reclamo' || cmd === 'queja') {
      if (await onProblema(f)) return
      await f.say(MSG.noRecentJob)
      return
    }
    await f.set(S.idle)
    return startOrder(f)
  }

  const f = new Flow(m, deps, session.state, session.context as Ctx)

  if (ORDER_STATES.has(f.state) && normalize(m.text) === 'cancelar') {
    await f.set(S.idle, CLEAR_ORDER)
    await f.say(MSG.abandoned)
    return
  }

  switch (f.state) {
    case S.nombre: return onName(f)
    case S.consentimiento: return onConsent(f)
    case S.inicio: return onStart(f)
    case S.categoria: return onCategory(f)
    case S.servicio: return onService(f)
    case S.sector: return onZone(f)
    case S.sinOferta: return onNoOffer(f)
    case S.direccion: return onAddress(f)
    case S.camino: return onPath(f)
    case S.dia: return onDay(f)
    case S.diaOtra: return onDay(f)
    case S.hora: return onHour(f)
    case S.notas: return onNotes(f)
    case S.resumen: return onSummary(f)
    case S.cambiar: return onChange(f)
    case S.despacho: return onDispatch(f)
    case S.despachoCancelar: return onDispatchCancel(f)
    case S.despachoAlternativas: return onAlternatives(f)
    case S.despachoPreferida: return onPreferred(f)
    case S.cita: return onCita(f)
    case S.citaCancelar: return onCitaCancel(f)
    case S.cierreRating: return onRating(f)
    case S.cierreComentario: return onComment(f)
    case S.cierrePropina: return onTip(f)
    case S.cierreProblema: return onProblemReason(f)
    default:
      // Unknown state (e.g. from a future hito rolled back): start over without losing the client.
      await f.set(S.idle, {})
      return handleClientMessage(m, deps)
  }
}
