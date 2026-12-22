// Dispatch end to end with fakes: order → offer → sí/no → confirmation; timers; alternatives; preferred pro;
// races; client cancellation of a confirmed appointment (spec §4, §2.9, §2.11).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Dispatcher } from '../lib/despacho/dispatcher'
import { handleProMessage, type ProBotDeps } from '../lib/pros/bot'
import { S } from '../lib/clientes/bot'
import type { Incoming } from '../lib/whatsapp'
import { Conversation, FakeDb, FakeWa, NOW, TODAY, TOMORROW, WA_ANA, WA_BEA, sd, bodies, buttonIds, lastButtons, lastList, rowIds, type Sent } from './fakes'

const CLIENT = '18090005555'
const AT_10 = sd(TOMORROW, '10:00')

class World {
  db = new FakeDb()
  cli = new FakeWa()
  pros = new FakeWa()
  team: string[] = []
  now = NOW
  dispatcher: Dispatcher
  client: Conversation
  proDeps: ProBotDeps
  private n = 0

  constructor(opts: { template?: boolean; catalog?: boolean } = {}) {
    this.db.clock = () => this.now
    this.db.seedNacoTomorrow()
    this.db.seedClient(CLIENT)
    const alertTeam = async (t: string) => { this.team.push(t) }
    const catalogBaseUrl = opts.catalog ? 'https://confia.example' : undefined
    this.dispatcher = new Dispatcher({
      db: this.db,
      pros: opts.template ? this.pros : { text: (to, b) => this.pros.text(to, b), buttons: (to, b, bt) => this.pros.buttons(to, b, bt) },
      clientes: this.cli,
      now: () => this.now,
      offerTemplate: opts.template ? { name: 'oferta_pro', lang: 'es' } : undefined,
      catalogBaseUrl,
      alertTeam,
    })
    this.client = new Conversation(CLIENT, {
      db: this.db, wa: this.cli, now: () => this.now, catalogBaseUrl, alertTeam,
      dispatch: this.dispatcher,
      notifyPro: (to, text) => this.pros.text(to, text),
    })
    this.proDeps = { db: this.db, wa: this.pros, now: () => this.now, offerReply: (pro, text) => this.dispatcher.onProReply(pro, text) }
  }

  /** Runs the client through a manicure in Naco tomorrow at 10:00 and taps "Pedir". Returns what was sent on both lines. */
  async placeOrder(first: string = 'hola'): Promise<{ cli: Sent[]; pros: Sent[]; requestId: string }> {
    await this.client.say(first)
    if (this.client.state === S.categoria) await this.client.tap('cat:c-unas')
    if (this.client.state === S.servicio) await this.client.tap('svc:s-mani')
    if (this.client.state === S.sector) await this.client.tap('zone:z-naco')
    if (this.client.state === S.direccion) await this.client.say('Av. Lope de Vega 29, apto 3A')
    if (this.client.state === S.camino) await this.client.tap('path:auto')
    await this.client.tap('day:tomorrow')
    await this.client.tap(`hour:${AT_10}`)
    await this.client.tap('notes:skip')
    assert.equal(this.client.state, S.resumen)
    this.cli.drain(); this.pros.drain()
    const cli = await this.client.tap('order:go')
    const requestId = this.db.requests[this.db.requests.length - 1].id
    return { cli, pros: this.pros.drain(), requestId }
  }

  async pro(wa: string, text: string, replyId: string | null = null): Promise<Sent[]> {
    const m: Incoming = { id: `wamid.p${++this.n}`, from: wa, type: replyId ? 'interactive' : 'text', text, replyId }
    await handleProMessage(m, this.proDeps)
    return this.pros.drain()
  }

  advance(minutes: number) { this.now = new Date(this.now.getTime() + minutes * 60_000) }
  async tick() { const s = await this.dispatcher.tick(); return { s, cli: this.cli.drain(), pros: this.pros.drain() } }
  request(id: string) { return this.db.requests.find((r) => r.id === id)! }
}

test('order placed → first offer goes to the top candidate as buttons; request is despachando', async () => {
  const w = new World()
  const { cli, pros, requestId } = await w.placeOrder()
  assert.match(bodies(cli)[0], /Buscamos tu profesional/)
  assert.equal(pros.length, 1)
  const offer = pros[0]
  assert.equal(offer.kind, 'buttons')
  assert.equal(offer.to, WA_ANA, 'Ana first (array order, no ratings)')
  assert.match(offer.body, /Nueva solicitud: Manicure · mañana 10:00 am · Naco · RD\$700/)
  assert.match(offer.body, /Clienta: Laura/)
  assert.match(offer.body, /5 minutos/)
  assert.deepEqual(buttonIds(pros), ['offer:si', 'offer:no'])
  assert.equal(w.request(requestId).status, 'despachando')
  assert.ok(w.request(requestId).dispatchStartedAt)
  assert.equal(w.team.length, 1, 'team alert for the new request')
})

test('with an approved template the offer goes as oferta_pro: six parameters and si/no payloads', async () => {
  const w = new World({ template: true })
  const { pros } = await w.placeOrder()
  assert.equal(pros[0].kind, 'template')
  const t = pros[0] as Extract<Sent, { kind: 'template' }>
  assert.equal(t.name, 'oferta_pro')
  assert.deepEqual(t.params, ['Manicure', 'mañana', '10:00 am', 'Naco', 'RD$700', 'Laura'])
  assert.deepEqual(t.payloads, ['si', 'no'])
})

test('pro taps Sí → job; client gets the confirmation with her photo and moves to cita; pro gets the address', async () => {
  const w = new World()
  const { requestId } = await w.placeOrder()
  const out = await w.pro(WA_ANA, 'Sí', 'offer:si')
  assert.equal(w.db.jobs.length, 1)
  assert.equal(w.request(requestId).status, 'asignada')
  // pro side
  assert.match(out[0].body, /Confirmado: Manicure · mañana 10:00 am · Naco/)
  assert.match(out[0].body, /Dirección: Av\. Lope de Vega 29, apto 3A/)
  assert.match(out[0].body, /RD\$700/)
  // client side
  const cli = w.cli.drain()
  assert.equal(cli.length, 1)
  assert.equal(cli[0].kind, 'image', 'Ana has a photo → image with caption')
  assert.match(cli[0].body, /✔ Confirmado\.\nAna R\. · Verificada · Nueva en Confía\nMañana 10:00 am · Manicure · RD\$700/)
  assert.equal(w.client.state, S.cita)
  assert.equal(w.client.ctx.job_id, w.db.jobs[0].id)
  assert.equal(w.team.length, 2, 'team alert for the confirmation')
})

test('pro says no → next candidate is offered; the first is thanked', async () => {
  const w = new World()
  await w.placeOrder()
  const out = await w.pro(WA_ANA, 'no puedo')
  assert.match(out[0].body, /Entendido/)
  assert.equal(out[1].kind, 'buttons')
  assert.equal(out[1].to, WA_BEA)
  assert.equal(w.db.offers.length, 2)
  assert.equal(w.db.offers[0].response, 'no')
})

test('free text from a pro with a pending offer is bounced and the offer stays open', async () => {
  const w = new World()
  await w.placeOrder()
  const out = await w.pro(WA_ANA, '¿a qué hora es?')
  assert.match(out[0].body, /Responde solo \*sí\* o \*no\*/)
  assert.equal(w.db.offers[0].response, null)
  assert.equal(w.db.offers.length, 1)
})

test('an offer expires after offer_ttl_min: the next tick moves on to the next pro', async () => {
  const w = new World()
  await w.placeOrder()
  w.advance(4)
  let t = await w.tick()
  assert.equal(t.pros.length, 0, 'still waiting at 4 min')
  w.advance(2)
  t = await w.tick()
  assert.equal(w.db.offers[0].response, 'sin_respuesta')
  assert.equal(t.pros.length, 1)
  assert.equal(t.pros[0].to, WA_BEA)
  assert.equal(t.s.offers, 1)
})

test('timers: "seguimos buscando" at 10 min, alternatives once candidates run out, escalation at 30 min', async () => {
  const w = new World()
  const { requestId } = await w.placeOrder()
  w.advance(6); await w.tick()                       // Ana expired → Bea offered (pending until 11)
  w.advance(4)                                       // 10 min
  let t = await w.tick()
  assert.deepEqual(bodies(t.cli), ['Seguimos buscando. Te aviso en cuanto confirme una profesional.'])
  t = await w.tick()
  assert.equal(t.cli.length, 0, 'the update goes out once')
  w.advance(2)                                       // 12 min: Bea expired, nobody left
  t = await w.tick()
  const list = lastList(t.cli)
  assert.ok(list, 'alternatives as a list')
  assert.match(list!.body, /Para mañana 10:00 am no hemos conseguido confirmación\. Hay disponibilidad mañana 9:30 am · mañana 10:30 am · mañana 9:00 am/)
  const ids = rowIds(t.cli)
  assert.ok(ids.includes(`alt:${sd(TOMORROW, '10:30')}`))
  assert.deepEqual(ids.slice(-2), ['alt:keep', 'alt:cancel'])
  assert.equal(w.client.state, S.despachoAlternativas)
  assert.equal(t.s.alternatives, 1)
  t = await w.tick()
  assert.equal(t.cli.length, 0, 'nothing more while she decides')
  w.advance(18)                                      // 30 min
  t = await w.tick()
  assert.equal(w.request(requestId).status, 'sin_oferta')
  assert.deepEqual(bodies(t.cli), ['No conseguimos profesional para esa hora. Nuestro equipo te escribe en breve para resolverlo.'])
  assert.equal(w.client.state, S.idle)
  assert.match(w.team[w.team.length - 1], /Sin profesional: Manicure · mañana 10:00 am · Naco/)
  assert.equal(t.s.escalated, 1)
})

test('client picks an alternative → request rescheduled and dispatched again from the top', async () => {
  const w = new World()
  const { requestId } = await w.placeOrder()
  w.advance(6); await w.tick(); w.advance(6); await w.tick()   // both expired → alternatives shown
  assert.equal(w.client.state, S.despachoAlternativas)
  w.cli.drain(); w.pros.drain()
  const at1030 = sd(TOMORROW, '10:30')
  const out = await w.client.tap(`alt:${at1030}`, 'Mañana 10:30 am')
  assert.match(bodies(out)[0], /buscamos profesional para mañana 10:30 am/)
  assert.equal(w.request(requestId).requestedAt, at1030)
  assert.equal(w.request(requestId).status, 'despachando')
  assert.equal(w.request(requestId).altSentAt, null, 'clock restarted')
  const pros = w.pros.drain()
  assert.equal(pros.length, 1)
  assert.equal(pros[0].to, WA_ANA, 'previous offers belong to the old time; Ana is asked again')
  assert.match(pros[0].body, /mañana 10:30 am/)
  assert.equal(w.client.state, S.despacho)
})

test('from the alternatives list: "Mantener mi hora" waits, "Cancelar pedido" cancels', async () => {
  const w = new World()
  const { requestId } = await w.placeOrder()
  w.advance(6); await w.tick(); w.advance(6); await w.tick()
  let out = await w.client.tap('alt:keep', 'Mantener mi hora')
  assert.match(bodies(out)[0], /seguimos buscando/)
  assert.equal(w.client.state, S.despacho)
  out = await w.client.say('cancelar')
  assert.deepEqual(buttonIds(out), ['cancel:yes', 'cancel:no'])
  out = await w.client.tap('cancel:yes')
  assert.equal(w.request(requestId).status, 'cancelada')
  assert.equal(w.client.state, S.idle)
})

test('preferred pro says no → the client is asked first and dispatch pauses; "Sí" → next pro', async () => {
  const w = new World({ catalog: true })
  const { pros, requestId } = await w.placeOrder('Quiero pedir manicure con ana-r')
  assert.equal(pros[0].to, WA_ANA)
  const out = await w.pro(WA_ANA, 'no')
  assert.equal(out.length, 1, 'no second offer yet')
  const cli = w.cli.drain()
  assert.match(cli[0].body, /Ana R\. no está disponible para esa hora\. ¿Te asigno otra profesional disponible\?/)
  assert.deepEqual(buttonIds(cli), ['pref:any', 'pref:catalog', 'cancel:yes'])
  assert.equal(w.client.state, S.despachoPreferida)
  assert.equal(w.request(requestId).paused, true)
  const t = await w.tick()
  assert.equal(t.pros.length, 0, 'paused: the tick offers nobody')
  const ans = await w.client.tap('pref:any', 'Sí')
  assert.match(bodies(ans)[0], /buscamos otra profesional/)
  const next = w.pros.drain()
  assert.equal(next.length, 1)
  assert.equal(next[0].to, WA_BEA)
  assert.equal(w.request(requestId).preferredProId, null)
  assert.equal(w.request(requestId).paused, false)
})

test('preferred pro says no → "Elegir otra" cancels and sends the catalog link; "Cancelar pedido" cancels', async () => {
  const w = new World({ catalog: true })
  const { requestId } = await w.placeOrder('Quiero pedir manicure con ana-r')
  await w.pro(WA_ANA, 'no'); w.cli.drain()
  const out = await w.client.tap('pref:catalog', 'Elegir otra')
  assert.match(bodies(out)[0], /https:\/\/confia\.example\/pros\?servicio=manicure&zona=naco/)
  assert.equal(w.request(requestId).status, 'cancelada')
  assert.equal(w.client.state, S.idle)

  const w2 = new World({ catalog: true })
  const r2 = await w2.placeOrder('Quiero pedir manicure con ana-r')
  await w2.pro(WA_ANA, 'no'); w2.cli.drain()
  const out2 = await w2.client.tap('cancel:yes', 'Cancelar pedido')
  assert.match(bodies(out2)[0], /Pedido cancelado/)
  assert.equal(w2.request(r2.requestId).status, 'cancelada')
})

test('no candidate from the start → alternatives at once; none either → escalation at once', async () => {
  const w = new World()
  w.db.blocks = []                                   // nobody declared availability
  const { cli, pros, requestId } = await w.placeOrder()
  assert.equal(pros.length, 0)
  assert.ok(lastList(cli), 'alternatives (the grid fixture still has starts)')
  assert.equal(w.client.state, S.despachoAlternativas)
  assert.equal(w.request(requestId).status, 'despachando')

  const w2 = new World()
  w2.db.blocks = []
  w2.db.starts = { 'z-naco': { 's-mani': { [TOMORROW]: [{ iso: AT_10, pros: [] }] } } }   // only the requested start exists
  const r2 = await w2.placeOrder()
  assert.match(bodies(r2.cli)[1], /No conseguimos profesional/)
  assert.equal(w2.request(r2.requestId).status, 'sin_oferta')
  assert.equal(w2.client.state, S.idle)
})

test('race: the pro accepts but already holds an overlapping appointment → told, next pro asked', async () => {
  const w = new World()
  await w.placeOrder()
  // Ana takes another 10:30 job between the offer and her answer
  w.db.jobs.push({ id: 'job-x', requestId: 'req-x', proId: 'p-ana', offerId: 'off-x', status: 'aceptado', scheduledAt: sd(TOMORROW, '10:30'), durationMin: 60, cancelledBy: null })
  w.db.requests.push({ id: 'req-x', clientId: 'other', serviceId: 's-mani', zoneId: 'z-naco', addressId: null, requestedAt: sd(TOMORROW, '10:30'), notes: null, status: 'asignada', preferredProId: null, sourceRef: null, notifyWhenOpen: false, createdAt: NOW.toISOString(), dispatchStartedAt: null, updateSentAt: null, altSentAt: null, paused: false })
  const out = await w.pro(WA_ANA, 'si')
  assert.match(out[0].body, /Esa hora ya se te ocupó/)
  assert.equal(out[1].to, WA_BEA)
  assert.equal(w.db.jobs.length, 1, 'no second job')
})

test('a pro whose offer expired and answers late is told the request closed or treated as a command', async () => {
  const w = new World()
  await w.placeOrder()
  w.advance(6); await w.tick()                       // Ana expired, Bea offered
  const out = await w.pro(WA_ANA, 'si')
  assert.match(out[0].body, /disponibilidad/, 'nothing pending for Ana → help text from the pro bot')
})

test('confirmed appointment: info, ayuda alerts the team, cancelar notifies the pro and closes the request', async () => {
  const w = new World()
  await w.placeOrder()
  await w.pro(WA_ANA, 'si'); w.cli.drain(); w.team.length = 0
  let out = await w.client.say('hola?')
  assert.match(bodies(out)[0], /Tu cita con Ana R\. es mañana 10:00 am/)
  out = await w.client.say('ayuda')
  assert.match(bodies(out)[0], /Nuestro equipo te escribe/)
  assert.match(w.team[0], /^Ayuda: Laura/)
  out = await w.client.say('cancelar')
  assert.match(lastButtons(out)!.body, /¿Seguro que quieres cancelar tu cita de mañana 10:00 am con Ana R\.\?/)
  out = await w.client.tap('cancel:no')
  assert.match(bodies(out)[0], /sigue en pie/)
  assert.equal(w.client.state, S.cita)
  await w.client.say('cancelar')
  out = await w.client.tap('cancel:yes')
  assert.match(bodies(out)[0], /Cita cancelada/)
  assert.equal(w.db.jobs[0].status, 'cancelado')
  assert.equal(w.db.jobs[0].cancelledBy, 'cliente')
  assert.equal(w.request(w.db.jobs[0].requestId).status, 'cancelada')
  const pros = w.pros.drain()
  assert.equal(pros[0].to, WA_ANA)
  assert.match(pros[0].body, /La cita de mañana 10:00 am fue cancelada por la clienta\./)
  assert.equal(w.client.state, S.idle)
  assert.equal(w.team.length, 1, 'not late: no extra alert')
  // and she can order again
  out = await w.client.say('hola')
  assert.equal(w.client.state, S.categoria)
})

test('late cancellation (< 2 h) alerts the team', async () => {
  const w = new World()
  const at11 = sd(TODAY, '11:00')                    // one hour from NOW
  w.db.blocks.push({ id: 'blk-ana-today', proId: 'p-ana', startsAt: sd(TODAY, '09:00'), endsAt: sd(TODAY, '14:00') })
  const client = w.db.clients.get(CLIENT)!
  const addr = await w.db.createAddress(client.id, 'z-naco', 'Calle 1')
  const id = await w.db.createRequest({ clientId: client.id, serviceId: 's-mani', zoneId: 'z-naco', addressId: addr.id, requestedAt: at11, notes: null, status: 'abierta', preferredProId: null, sourceRef: null, notifyWhenOpen: false })
  await w.dispatcher.start(id)
  await w.pro(WA_ANA, 'si'); w.cli.drain(); w.team.length = 0
  await w.client.say('cancelar')
  await w.client.tap('cancel:yes')
  assert.match(w.team[0], /^Cancelación tardía: Laura/)
})

test('a client who writes while her appointment is confirmed lands in cita, and "pedir" starts a new order', async () => {
  const w = new World()
  await w.placeOrder()
  await w.pro(WA_ANA, 'si'); w.cli.drain()
  w.db.sessions.delete(CLIENT)                       // session lost
  let out = await w.client.say('hola')
  assert.match(bodies(out)[0], /Tu cita con Ana R\./)
  assert.equal(w.client.state, S.cita)
  out = await w.client.say('pedir')
  assert.match(bodies(out)[0], /Hola de nuevo, Laura/)
  assert.equal(w.client.state, S.categoria)
})
