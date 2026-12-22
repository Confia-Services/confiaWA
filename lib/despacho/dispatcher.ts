// Dispatch orchestrator (spec claude/confia-cliente-spec-v1.md §4 and §2.9, hito 4).
//
// Stateless: every decision is taken from `dispatch_pending()` and the offers table. It runs on three triggers:
// right after the client places an order (`start`), on every pro reply (`onProReply`) and once a minute (`tick`,
// POST /api/dispatch/tick). One offer at a time per request, `offer_ttl_min` each; timed messages to the client at
// `dispatch_update_min`, `dispatch_alt_min` and `dispatch_escalate_min` after the first offer.
//
// All I/O goes through `DispatchDeps` so the whole thing runs in tests against in-memory fakes.

import type { Button, ListSection } from '../whatsapp'
import { formatDayLong, formatHour, formatPrice, formatWhen, dateInTz, publicName } from '../clientes/format'
import type { DispatchDb, JobCard, NewOffer, PendingRequest } from './db'

export interface ProOutbox {
  text(to: string, body: string): Promise<void>
  buttons(to: string, body: string, buttons: Button[]): Promise<void>
  /** Approved template; absent when the deployment has none (then offers go as buttons). */
  template?(to: string, name: string, lang: string, bodyParams: string[], buttonPayloads: string[]): Promise<void>
}

export interface ClientOutbox {
  text(to: string, body: string): Promise<void>
  buttons(to: string, body: string, buttons: Button[]): Promise<void>
  list(to: string, body: string, buttonLabel: string, sections: ListSection[]): Promise<void>
  image?(to: string, url: string, caption: string): Promise<void>
}

export interface DispatchDeps {
  db: DispatchDb
  pros: ProOutbox
  clientes: ClientOutbox
  now(): Date
  /** Name (and language) of the `oferta_pro` template. Without it, offers are interactive buttons. */
  offerTemplate?: { name: string; lang: string }
  catalogBaseUrl?: string
  alertTeam?(text: string): Promise<void>
}

/** Client session states the dispatcher hands over to the client bot (kept in sync with lib/clientes/bot.ts S). */
export const CLIENT_STATE = {
  despacho: 'despacho',
  alternativas: 'despacho.alternativas',
  preferida: 'despacho.preferida',
  cita: 'cita',
  idle: 'idle',
} as const

/** Button and row ids the client bot answers to. */
export const DISPATCH_IDS = {
  altPrefix: 'alt:',
  altKeep: 'alt:keep',
  altCancel: 'alt:cancel',
  prefAny: 'pref:any',
  prefCatalog: 'pref:catalog',
  cancelYes: 'cancel:yes',
  offerYes: 'offer:si',
  offerNo: 'offer:no',
}

const MAX_PER_TICK = 25
const MAX_ALTERNATIVES = 6

// ---------------------------------------------------------------------------
// Copy (Confía speaks as a company; intermediation language — CLAUDE.md §5b, §7)
// ---------------------------------------------------------------------------

const PRO = {
  offer: (service: string, when: string, zone: string, price: string, client: string, ttl: number) =>
    `Nueva solicitud: ${service} · ${when} · ${zone} · ${price}.\nClienta: ${client}.\n¿Puedes tomarla? Responde *sí* o *no* en los próximos ${ttl} minutos.`,
  onlyYesNo: 'Responde solo *sí* o *no* a la solicitud, por favor.',
  noted: 'Entendido, gracias por avisar. Te escribimos con la próxima.',
  overlap: 'Esa hora ya se te ocupó con otra cita, así que esta solicitud sigue con otra profesional.',
  closed: 'Esa solicitud ya se cerró. Gracias por responder; te avisamos de la próxima.',
  confirmed: (c: JobCard, when: string) => {
    const lines = [
      `Confirmado: ${c.serviceName} · ${when} · ${c.zoneName}.`,
      `Clienta: ${c.clientName}.`,
      `Dirección: ${c.addressLine ?? 'pendiente'}.`,
    ]
    if (c.notes) lines.push(`Notas de la clienta: ${c.notes}`)
    lines.push(`Precio acordado: ${formatPrice(c.price)}, te lo paga la clienta al terminar.`)
    lines.push('Ella te escribe por aquí y tú le respondes por este chat; ninguna ve el número de la otra. Si vas tarde: *voy tarde, 3:30*.')
    lines.push('Al terminar, manda al menos una foto del trabajo y escribe *listo*. Si surge algo, *ayuda*.')
    return lines.join('\n')
  },
}

const CLI = {
  searching: 'Seguimos buscando. Te aviso en cuanto confirme una profesional.',
  alternatives: (when: string, top: string[]) =>
    `Para ${when} no hemos conseguido confirmación. Hay disponibilidad ${top.join(' · ')}.`,
  escalated: 'No conseguimos profesional para esa hora. Nuestro equipo te escribe en breve para resolverlo.',
  preferredNo: (pro: string) => `${pro} no está disponible para esa hora. ¿Te asigno otra profesional disponible?`,
  confirmed: (c: JobCard, when: string) => {
    const pro = publicName(c.proName)
    const badge = c.proRatingCount > 0 && c.proRating !== null
      ? `★ ${c.proRating.toFixed(1)} (${c.proJobsClosed} trabajo${c.proJobsClosed === 1 ? '' : 's'})`
      : 'Nueva en Confía'
    return [
      '✔ Confirmado.',
      `${pro} · Verificada · ${badge}`,
      `${capitalizeFirst(when)} · ${c.serviceName} · ${formatPrice(c.price)}`,
      `Puedes escribirle a ${pro} por aquí: lo que mandes (texto, fotos, audios, ubicación) se lo pasamos con tu nombre. Para cancelar, escribe *cancelar*; para nuestro equipo, *ayuda*.`,
    ].join('\n')
  },
}

function capitalizeFirst(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function minutes(settings: Record<string, unknown>, key: string, fallback: number): number {
  const v = settings[key]
  const n = typeof v === 'number' ? v : typeof v === 'string' ? parseInt(v, 10) : NaN
  return isNaN(n) ? fallback : n
}

/** WhatsApp wants digits only; pros.phone is stored as E.164 with "+". */
function waId(phone: string): string {
  return phone.replace(/^\+/, '')
}

export type TickSummary = { requests: number; offers: number; alternatives: number; escalated: number; errors: number }

export class Dispatcher {
  constructor(readonly deps: DispatchDeps) {}

  private get db() { return this.deps.db }
  private get today() { return dateInTz(this.deps.now()) }

  /** First offer for a request the client just placed. */
  async start(requestId: string): Promise<void> {
    const [r] = await this.db.pending(requestId)
    if (r) await this.advance(r, this.emptySummary())
  }

  /** The client answered about her preferred pro (or kept her hour): dispatch goes on. */
  async resume(requestId: string, opts: { dropPreferred?: boolean } = {}): Promise<void> {
    if (opts.dropPreferred) await this.db.dropPreferredPro(requestId)
    await this.db.setPaused(requestId, false)
    await this.start(requestId)
  }

  /** The client picked an alternative start: the request is rescheduled and dispatched from scratch. */
  async restart(requestId: string, requestedAt: string): Promise<void> {
    await this.db.reschedule(requestId, requestedAt)
    await this.start(requestId)
  }

  /** Once a minute: expire offers, then move every open request one step. */
  async tick(): Promise<TickSummary> {
    const s = this.emptySummary()
    await this.db.expireOffers()
    const rows = await this.db.pending()
    s.requests = rows.length
    for (const r of rows.slice(0, MAX_PER_TICK)) {
      try {
        await this.advance(r, s)
      } catch (err) {
        s.errors++
        console.error(`[despacho] request ${r.id}:`, err)
      }
    }
    return s
  }

  /**
   * A registered pro wrote on the pros line. True when the text was the answer to her pending offer (handled here);
   * false when she has nothing pending and the text is a command for the pro bot.
   */
  async onProReply(pro: { id: string; phone: string }, text: string): Promise<boolean> {
    const rp = await this.db.proReply(pro.id, text)
    const to = waId(pro.phone)
    switch (rp.outcome) {
      case 'none':
        return false
      case 'invalida':
        await this.deps.pros.text(to, PRO.onlyYesNo)
        return true
      case 'request_closed':
        await this.deps.pros.text(to, PRO.closed)
        return true
      case 'overlap':
        await this.deps.pros.text(to, PRO.overlap)
        await this.continueRequest(rp.requestId!)
        return true
      case 'no': {
        await this.deps.pros.text(to, PRO.noted)
        const [r] = await this.db.pending(rp.requestId!)
        if (!r) return true
        if (r.preferredProId === pro.id) await this.askAboutPreferred(r)
        else await this.advance(r, this.emptySummary())
        return true
      }
      case 'job': {
        const card = await this.db.jobCard(rp.jobId!)
        if (card) await this.confirm(card)
        return true
      }
    }
  }

  // -------------------------------------------------------------------------

  private emptySummary(): TickSummary {
    return { requests: 0, offers: 0, alternatives: 0, escalated: 0, errors: 0 }
  }

  private async continueRequest(requestId: string) {
    const [r] = await this.db.pending(requestId)
    if (r) await this.advance(r, this.emptySummary())
  }

  /** One step for one request: a fresh offer if nothing is pending, then the timed client messages. */
  private async advance(r: PendingRequest, s: TickSummary): Promise<void> {
    const settings = await this.db.settings()
    const now = this.deps.now()

    // The requested time has come and nobody confirmed: the team takes it.
    if (new Date(r.requestedAt).getTime() <= now.getTime()) return this.escalate(r, s)

    let offer: NewOffer | null = null
    if (!r.offerPending && !r.paused) {
      offer = await this.db.nextOffer(r.id)
      if (offer) {
        await this.sendOffer(r, offer, minutes(settings, 'offer_ttl_min', 5))
        s.offers++
      }
    }
    const pending = r.offerPending || offer !== null

    // Candidates exhausted (or none from the start): alternatives right away, and the team if there are none either.
    if (!pending && !r.paused) {
      if (!r.altSentAt) {
        if (await this.sendAlternatives(r)) { s.alternatives++; return }
        return this.escalate(r, s)
      }
      // Alternatives shown and unanswered: give the client until the escalation deadline.
    }

    const started = new Date(r.dispatchStartedAt ?? r.createdAt).getTime()
    const elapsed = (now.getTime() - started) / 60000
    if (elapsed >= minutes(settings, 'dispatch_escalate_min', 30)) return this.escalate(r, s)
    if (pending || r.paused) {
      if (elapsed >= minutes(settings, 'dispatch_alt_min', 20) && !r.altSentAt) {
        if (await this.sendAlternatives(r)) s.alternatives++
        return
      }
      if (elapsed >= minutes(settings, 'dispatch_update_min', 10) && !r.updateSentAt && r.clientWa) {
        await this.deps.clientes.text(r.clientWa, CLI.searching)
        await this.db.markUpdateSent(r.id)
      }
    }
  }

  private async sendOffer(r: PendingRequest, offer: NewOffer, ttl: number) {
    const to = waId(offer.proPhone)
    const when = formatWhen(r.requestedAt, this.today)
    const price = formatPrice(r.price)
    const t = this.deps.offerTemplate
    if (t && this.deps.pros.template) {
      await this.deps.pros.template(
        to, t.name, t.lang,
        [r.serviceName, formatDayLong(dateInTz(new Date(r.requestedAt)), this.today), formatHour(r.requestedAt), r.zoneName, price, r.clientName],
        ['si', 'no'],
      )
    } else {
      await this.deps.pros.buttons(to, PRO.offer(r.serviceName, when, r.zoneName, price, r.clientName, ttl), [
        { id: DISPATCH_IDS.offerYes, title: 'Sí' },
        { id: DISPATCH_IDS.offerNo, title: 'No' },
      ])
    }
  }

  /** Other starts for the same zone + service. False when there are none (or the client has no WhatsApp id). */
  private async sendAlternatives(r: PendingRequest): Promise<boolean> {
    if (!r.clientWa) return false
    const slots = (await this.db.alternatives(r.id)).slice(0, MAX_ALTERNATIVES)
    if (slots.length === 0) return false
    const rows = slots.map((iso) => ({ id: `${DISPATCH_IDS.altPrefix}${iso}`, title: capitalizeFirst(formatWhen(iso, this.today)) }))
    const sections: ListSection[] = [
      { title: 'Otras horas', rows },
      { title: 'O si prefieres', rows: [{ id: DISPATCH_IDS.altKeep, title: 'Mantener mi hora' }, { id: DISPATCH_IDS.altCancel, title: 'Cancelar pedido' }] },
    ]
    const top = slots.slice(0, 3).map((iso) => formatWhen(iso, this.today))
    await this.db.setClientSession(r.clientWa, r.clientId, CLIENT_STATE.alternativas, {
      client_id: r.clientId, first_name: r.clientName, request_id: r.id,
      menu: sections.flatMap((sec) => sec.rows.map((row) => ({ id: row.id, title: row.title }))),
    })
    await this.deps.clientes.list(r.clientWa, CLI.alternatives(formatWhen(r.requestedAt, this.today), top), 'Ver horas', sections)
    await this.db.markAltSent(r.id)
    return true
  }

  /** The preferred pro said no: the client decides before anyone else is asked (§2.9). */
  private async askAboutPreferred(r: PendingRequest) {
    if (!r.clientWa) return this.resume(r.id, { dropPreferred: true })
    await this.db.setPaused(r.id, true)
    const buttons: Button[] = [{ id: DISPATCH_IDS.prefAny, title: 'Sí' }]
    if (this.deps.catalogBaseUrl) buttons.push({ id: DISPATCH_IDS.prefCatalog, title: 'Elegir otra' })
    buttons.push({ id: DISPATCH_IDS.cancelYes, title: 'Cancelar pedido' })
    await this.db.setClientSession(r.clientWa, r.clientId, CLIENT_STATE.preferida, {
      client_id: r.clientId, first_name: r.clientName, request_id: r.id, service_id: r.serviceId, service_slug: r.serviceSlug, zone_slug: r.zoneSlug,
      menu: buttons.map((b) => ({ id: b.id, title: b.title })),
    })
    await this.deps.clientes.buttons(r.clientWa, CLI.preferredNo(publicName(r.preferredProName)), buttons)
  }

  private async escalate(r: PendingRequest, s: TickSummary) {
    await this.db.closeWithoutOffer(r.id)
    s.escalated++
    if (r.clientWa) {
      await this.db.setClientSession(r.clientWa, r.clientId, CLIENT_STATE.idle, { client_id: r.clientId, first_name: r.clientName })
      await this.deps.clientes.text(r.clientWa, CLI.escalated)
    }
    if (this.deps.alertTeam) {
      await this.deps.alertTeam(
        `Sin profesional: ${r.serviceName} · ${formatWhen(r.requestedAt, this.today)} · ${r.zoneName}\n${r.clientName}${r.clientWa ? ` · wa ${r.clientWa}` : ''} · ${r.offersSent} oferta(s)\nrequest ${r.id}`,
      )
    }
  }

  /** The job exists: both sides get the confirmation (§2.9) and the client's conversation moves to `cita`. */
  private async confirm(c: JobCard) {
    const when = formatWhen(c.scheduledAt, this.today)
    await this.deps.pros.text(waId(c.proPhone), PRO.confirmed(c, when))
    if (c.clientWa) {
      await this.db.setClientSession(c.clientWa, c.clientId, CLIENT_STATE.cita, { client_id: c.clientId, first_name: c.clientName, job_id: c.jobId })
      const text = CLI.confirmed(c, when)
      if (c.proPhotoUrl && this.deps.clientes.image) await this.deps.clientes.image(c.clientWa, c.proPhotoUrl, text)
      else await this.deps.clientes.text(c.clientWa, text)
    }
    if (this.deps.alertTeam) {
      await this.deps.alertTeam(`Confirmada: ${c.serviceName} · ${when} · ${c.zoneName}\n${publicName(c.proName)} → ${c.clientName}\njob ${c.jobId}`)
    }
  }
}
