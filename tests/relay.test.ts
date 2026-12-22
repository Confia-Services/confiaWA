// Relay and close end to end with fakes (spec §2.10–2.12, hito 5): messages both ways with the sender's name,
// blocked phone numbers and call requests, media, photos of the work, listo, rating, comment, tip, problema,
// voy tarde, and the pro's own close (rating the client, payment).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Dispatcher } from '../lib/despacho/dispatcher'
import { handleProMessage, P, type ProBotDeps } from '../lib/pros/bot'
import { Relay, blockReason, parseLate } from '../lib/relay/relay'
import { S } from '../lib/clientes/bot'
import type { Incoming } from '../lib/whatsapp'
import { Conversation, FakeDb, FakeMedia, FakeWa, NOW, TOMORROW, WA_ANA, sd, bodies, lastButtons, lastList, rowIds, type Sent } from './fakes'

const CLIENT = '18090005555'
const AT_10 = sd(TOMORROW, '10:00')

class World {
  db = new FakeDb()
  cli = new FakeWa()
  pros = new FakeWa()
  media = new FakeMedia()
  team: string[] = []
  now = NOW
  dispatcher: Dispatcher
  relay: Relay
  client: Conversation
  proDeps: ProBotDeps
  private n = 0

  constructor() {
    this.db.clock = () => this.now
    this.db.seedNacoTomorrow()
    this.db.seedClient(CLIENT)
    const alertTeam = async (t: string) => { this.team.push(t) }
    this.dispatcher = new Dispatcher({
      db: this.db,
      pros: { text: (to, b) => this.pros.text(to, b), buttons: (to, b, bt) => this.pros.buttons(to, b, bt) },
      clientes: this.cli, now: () => this.now, alertTeam,
    })
    this.relay = new Relay({ db: this.db, pros: this.pros, clientes: this.cli, media: this.media, now: () => this.now, alertTeam })
    this.client = new Conversation(CLIENT, {
      db: this.db, wa: this.cli, now: () => this.now, alertTeam,
      dispatch: this.dispatcher, notifyPro: (to, text) => this.pros.text(to, text), relay: this.relay,
    })
    this.proDeps = {
      db: this.db, wa: this.pros, now: () => this.now,
      offerReply: (pro, text) => this.dispatcher.onProReply(pro, text), relay: this.relay, alertTeam,
    }
  }

  /** Manicure in Naco tomorrow 10:00, Ana accepts. Both outboxes drained. */
  async confirmed() {
    await this.client.say('hola')
    await this.client.tap('cat:c-unas'); await this.client.tap('svc:s-mani'); await this.client.tap('zone:z-naco')
    await this.client.say('Av. Lope de Vega 29, apto 3A'); await this.client.tap('path:auto')
    await this.client.tap('day:tomorrow'); await this.client.tap(`hour:${AT_10}`); await this.client.tap('notes:skip')
    await this.client.tap('order:go')
    await this.pro('si')
    this.cli.drain(); this.pros.drain(); this.team.length = 0
    assert.equal(this.client.state, S.cita)
    assert.equal(this.db.jobs[0].status, 'aceptado')
    return this.db.jobs[0]
  }

  pro(text: string, replyId: string | null = null) { return this.proDeliver({ type: replyId ? 'interactive' : 'text', text, replyId }) }
  proMedia(kind: 'image' | 'audio' | 'video' | 'document' | 'sticker', id: string, caption = '') {
    return this.proDeliver({ type: kind, text: '', replyId: null, media: { kind, id, mimeType: kind === 'image' ? 'image/jpeg' : `${kind}/x`, caption } })
  }
  private async proDeliver(p: Partial<Incoming>): Promise<Sent[]> {
    const m: Incoming = { id: `wamid.p${++this.n}`, from: WA_ANA, type: 'text', text: '', replyId: null, ...p }
    await handleProMessage(m, this.proDeps)
    return this.pros.drain()
  }
  advance(minutes: number) { this.now = new Date(this.now.getTime() + minutes * 60_000) }
  job() { return this.db.jobs[0] }
}

test('blockReason mirrors the database: DR numbers, long digit runs and call requests', () => {
  assert.equal(blockReason('llámame al 809-555-1234'), 'telefono')
  assert.equal(blockReason('mi cel es 8295551234'), 'telefono')
  assert.equal(blockReason('escríbeme al 1 (829) 555 12 34'), 'telefono')
  assert.equal(blockReason('mejor llámame'), 'llamada')
  assert.equal(blockReason('pásame tu número'), 'llamada')
  assert.equal(blockReason('te escribo por whatsapp'), 'llamada')
  assert.equal(blockReason('subo en 5 min, apto 3A'), null)
  assert.equal(blockReason('son RD$700, ¿verdad?'), null)
})

test('parseLate reads the new hour on the appointment day', () => {
  assert.equal(parseLate('voy tarde, 10:30', AT_10), sd(TOMORROW, '10:30'))
  assert.equal(parseLate('voy tarde 11', AT_10), sd(TOMORROW, '11:00'))
  assert.equal(parseLate('llego a las 3:15pm', AT_10), sd(TOMORROW, '15:15'))
  assert.equal(parseLate('llego 2', AT_10), sd(TOMORROW, '14:00'), 'no am/pm before the original start → afternoon')
  assert.equal(parseLate('voy tarde', AT_10), null)
  assert.equal(parseLate('voy tarde, 25:00', AT_10), null)
})

test('messages travel both ways with the first name in front, never a number, and the first one activates the job', async () => {
  const w = new World()
  const job = await w.confirmed()
  let out = await w.client.say('Hola Ana, el portero te abre. Apto 3A')
  assert.equal(out.length, 0, 'no echo to the client')
  let pros = w.pros.drain()
  assert.equal(pros.length, 1)
  assert.equal(pros[0].to, WA_ANA)
  assert.equal(pros[0].body, 'Laura: Hola Ana, el portero te abre. Apto 3A')
  assert.equal(w.job().status, 'activo')
  assert.equal(w.client.state, S.cita)

  pros = await w.pro('Perfecto, llego 9:55')
  assert.equal(pros.length, 0, 'no echo to the pro')
  out = w.cli.drain()
  assert.equal(out[0].to, CLIENT)
  assert.equal(out[0].body, 'Ana: Perfecto, llego 9:55')

  const recorded = w.db.messages.filter((m) => m.jobId === job.id && !m.blocked)
  assert.deepEqual(recorded.map((m) => m.direction), ['cliente_a_pro', 'pro_a_cliente'])
  assert.ok(recorded.every((m) => m.externalInId?.startsWith('wamid.')))
})

test('phone numbers and call requests are blocked on both sides and logged with the reason', async () => {
  const w = new World()
  await w.confirmed()
  let out = await w.client.say('Mejor llámame al 809-555-1234')
  assert.match(bodies(out)[0], /Por seguridad, las conversaciones se mantienen aquí/)
  assert.equal(w.pros.drain().length, 0, 'nothing reaches the pro')
  const pros = await w.pro('pásame tu número y te llamo')
  assert.match(pros[0].body, /Por seguridad/)
  assert.equal(w.cli.drain().length, 0)
  assert.deepEqual(w.db.messages.map((m) => m.blocked), ['telefono', 'llamada'])
  assert.equal(w.job().status, 'aceptado', 'blocked messages do not activate the job')
})

test('audio, video, documents and location are forwarded; media is re-uploaded on the other line', async () => {
  const w = new World()
  await w.confirmed()
  await w.client.media('audio', 'media-a1')
  let pros = w.pros.drain()
  assert.equal(pros[0].kind, 'media')
  assert.equal((pros[0] as { mediaId: string }).mediaId, 'media-a1@pros')
  assert.equal(pros[0].body, '', 'audio takes no caption')
  assert.deepEqual(w.media.transfers, [{ mediaId: 'media-a1', to: 'pros' }])

  await w.client.media('video', 'media-v1', 'así quiero las uñas')
  pros = w.pros.drain()
  assert.equal(pros[0].body, 'Laura: así quiero las uñas')

  await w.client.location(18.47, -69.94)
  pros = w.pros.drain()
  assert.equal(pros[0].body, 'Laura: ubicación')
  assert.equal(pros[1].kind, 'location')

  await w.proMedia('document', 'media-d1')
  const cli = w.cli.drain()
  assert.equal(cli[0].kind, 'media')
  assert.equal((cli[0] as { mediaId: string }).mediaId, 'media-d1@clientes')
  assert.equal(cli[0].body, 'Ana')

  // a caption with a phone number is blocked like text
  await w.client.media('video', 'media-v2', 'llámame 809 555 1234')
  assert.equal(w.pros.drain().length, 0)
  assert.equal(w.db.messages.filter((m) => m.blocked === 'telefono').length, 1)
  // client images do travel to the pro (only the pro's images are kept as work photos)
  await w.client.media('image', 'media-i1')
  assert.equal(w.pros.drain()[0].kind, 'media')
})

test('cita shows the appointment, ayuda alerts the team, commands do not reach the pro', async () => {
  const w = new World()
  await w.confirmed()
  let out = await w.client.say('cita')
  assert.match(bodies(out)[0], /Tu cita con Ana R\. es mañana 10:00 am/)
  assert.equal(w.pros.drain().length, 0)
  out = await w.client.say('ayuda')
  assert.match(bodies(out)[0], /Nuestro equipo te escribe/)
  assert.match(w.team[0], /^Ayuda: Laura/)
  const pros = await w.pro('cita')
  assert.match(pros[0].body, /Tu cita: Manicure · mañana 10:00 am · Naco\.\nClienta: Laura\.\nDirección: Av\. Lope de Vega 29, apto 3A\./)
  assert.equal(w.cli.drain().length, 0)
  const help = await w.pro('ayuda')
  assert.match(help[0].body, /Nuestro equipo te escribe/)
  assert.match(w.team[1], /^Ayuda \(pro\): Ana/)
})

test('voy tarde moves the start and tells the client; an overlap is refused', async () => {
  const w = new World()
  await w.confirmed()
  let pros = await w.pro('voy tarde, 10:30')
  assert.match(pros[0].body, /Anotado: nueva hora 10:30 am\. Se lo avisamos a Laura\./)
  const cli = w.cli.drain()
  assert.equal(cli[0].body, 'Ana: voy tarde, llego a las 10:30 am.')
  assert.equal(w.job().scheduledAt, sd(TOMORROW, '10:30'))
  pros = await w.pro('voy tarde')
  assert.match(pros[0].body, /Dime la hora nueva/)
  // another job of Ana's at 12:00 → 11:30 overlaps (60 min)
  w.db.jobs.push({ id: 'j-other', requestId: w.job().requestId, proId: 'p-ana', offerId: 'x', status: 'aceptado', scheduledAt: sd(TOMORROW, '12:00'), durationMin: 60, cancelledBy: null })
  pros = await w.pro('voy tarde, 11:30')
  assert.match(pros[0].body, /A esa hora tienes otra cita/)
  assert.equal(w.job().scheduledAt, sd(TOMORROW, '10:30'))
})

test('photos are kept as the record of the work, listo needs one, then the client rates, comments and tips', async () => {
  const w = new World()
  const job = await w.confirmed()
  let pros = await w.pro('listo')
  assert.match(pros[0].body, /manda al menos una foto/)
  assert.equal(w.job().status, 'aceptado')

  pros = await w.proMedia('image', 'media-p1')
  assert.equal(pros[0].body, 'Foto guardada (1). Cuando termines, escribe *listo*.')
  assert.equal(w.cli.drain().length, 0, 'photos are not relayed live')
  pros = await w.proMedia('image', 'media-p2', 'quedaron así')
  assert.equal(pros[0].body, 'Foto guardada (2). Cuando termines, escribe *listo*.')
  assert.deepEqual(w.media.photos.map((p) => p.path), [`${job.id}/wamid.p3.jpg`, `${job.id}/wamid.p4.jpg`])

  pros = await w.pro('listo')
  assert.equal(w.job().status, 'esperando_cliente')
  assert.match(lastList(pros)!.body, /Le avisamos a Laura para que califique\.\n¿Cómo te fue con ella\?/)
  assert.deepEqual(rowIds(pros), ['rate:5', 'rate:4', 'rate:3', 'rate:2', 'rate:1'])
  assert.equal(w.db.proSessions.get(WA_ANA)?.state, P.ratingCliente)

  const cli = w.cli.drain()
  assert.equal(cli.filter((s) => s.kind === 'image').length, 2, 'the client gets both photos')
  assert.match(lastList(cli)!.body, /Ana R\. marcó el trabajo como terminado\.\n¿Cómo te fue\? Califica del 1 al 5\./)
  assert.equal(cli.indexOf(lastList(cli)!), cli.length - 1, 'photos first, then the rating list')
  assert.equal(w.client.state, S.cierreRating)

  let out = await w.client.say('me encantó')
  assert.match(lastList(out)!.body, /Califica del 1 al 5/, 'not a rating → asked again')
  out = await w.client.tap('rate:5')
  assert.equal(w.job().status, 'cerrado')
  assert.ok(w.job().guaranteeUntil)
  assert.match(lastButtons(out)!.body, /¿Quieres dejarle un comentario a Ana R\.\?/)
  assert.equal(w.client.state, S.cierreComentario)
  out = await w.client.say('Puntual y muy profesional')
  assert.match(bodies(out)[0], /Si quieres dejarle propina a Ana R\., escribe \*cuenta\*[^]*escribe \*problema\*/)
  assert.equal(w.client.state, S.idle)
  assert.deepEqual(w.db.ratings.filter((r) => r.direction === 'cliente_a_pro'), [{ jobId: job.id, direction: 'cliente_a_pro', score: 5, comment: 'Puntual y muy profesional' }])
  assert.equal(w.team.length, 0, 'a good rating alerts nobody')

  // tip: cuenta → account data → amount
  out = await w.client.say('cuenta')
  assert.match(bodies(out)[0], /todavía no registró una cuenta/)
  w.db.payouts['p-ana'] = { bank: 'Banreservas', accountType: 'ahorros', accountNumber: '0000000000', holderName: 'Ana Rodríguez' }
  out = await w.client.say('cuenta')
  assert.match(bodies(out)[0], /Datos de Ana R\. para la propina:\nBanreservas · ahorros · 0000000000\nTitular: Ana Rodríguez/)
  assert.equal(w.client.state, S.cierrePropina)
  out = await w.client.say('RD$200')
  assert.match(bodies(out)[0], /Anotado: RD\$200 para Ana R\./)
  assert.deepEqual(w.db.tips, [{ jobId: job.id, amount: 200 }])
  assert.equal(w.client.state, S.idle)

  // the pro closes her side
  pros = await w.pro('5', 'rate:5')
  assert.match(lastButtons(pros)!.body, /¿Te pagó Laura\?/)
  assert.equal(w.db.proSessions.get(WA_ANA)?.state, P.pago)
  pros = await w.pro('Sí, pagó', 'pay:pago')
  assert.match(pros[0].body, /Quedas libre para la próxima solicitud/)
  assert.equal(w.db.proSessions.get(WA_ANA)?.state, P.idle)
  assert.deepEqual(w.db.payments, [{ jobId: job.id, status: 'pago' }])
  assert.deepEqual(w.db.ratings.find((r) => r.direction === 'pro_a_cliente')?.score, 5)
  // and she is back to normal commands
  pros = await w.pro('listo')
  assert.match(pros[0].body, /No tienes ninguna cita abierta/)
})

test('a low rating alerts the team at once; skipping the comment; problema opens a dispute inside the guarantee', async () => {
  const w = new World()
  const job = await w.confirmed()
  await w.proMedia('image', 'media-p1')
  await w.pro('listo'); w.cli.drain()
  let out = await w.client.say('2')
  assert.match(w.team[0], /^QC: Laura calificó 2\/5 a Ana R\./)
  out = await w.client.tap('comment:skip')
  assert.match(bodies(out)[0], /escribe \*problema\*/)
  assert.equal(w.db.ratings[0].comment, null)

  out = await w.client.say('problema')
  assert.equal(bodies(out)[0], 'Cuéntame qué pasó.')
  assert.equal(w.client.state, S.cierreProblema)
  out = await w.client.say('Se levantó el esmalte al día siguiente')
  assert.match(bodies(out)[0], /Nuestro equipo lo revisa y te escribe hoy\./)
  assert.equal(w.job().status, 'en_disputa')
  assert.deepEqual(w.db.disputes, [{ jobId: job.id, openedBy: 'cliente', reason: 'Se levantó el esmalte al día siguiente', status: 'abierta' }])
  assert.match(w.team[1], /^Problema \(ok\): Laura · Ana R\.\nSe levantó el esmalte/)
  assert.equal(w.client.state, S.idle)

  await w.client.say('problema')
  out = await w.client.say('otra vez')
  assert.match(bodies(out)[0], /Ya tenemos tu reclamo abierto/)
})

test('after the guarantee, problema and cuenta find no job; a new order starts instead', async () => {
  const w = new World()
  await w.confirmed()
  await w.proMedia('image', 'media-p1')
  await w.pro('listo'); w.cli.drain()
  await w.client.tap('rate:4'); await w.client.tap('comment:skip'); w.cli.drain()
  w.advance(9 * 24 * 60)
  let out = await w.client.say('problema')
  assert.match(bodies(out)[0], /No encuentro una cita reciente tuya/)
  out = await w.client.say('cuenta')
  assert.match(bodies(out)[0], /No encuentro una cita reciente tuya/)
  out = await w.client.say('hola')
  assert.equal(w.client.state, S.inicio)                 // hito 7: she has a past order to repeat
  assert.match(lastButtons(out)!.body, /La última vez pediste Manicure con Ana R\./)
  await w.client.tap('start:other')
  assert.equal(w.client.state, S.categoria)
})

test('the client can still rate after the automatic close, and a lost session recovers into the rating', async () => {
  const w = new World()
  await w.confirmed()
  await w.proMedia('image', 'media-p1')
  await w.pro('listo'); w.cli.drain()
  w.db.sessions.delete(CLIENT)                           // session lost while waiting
  let out = await w.client.say('hola')
  assert.match(lastList(out)!.body, /¿Cómo te fue con Ana R\.\? Califica del 1 al 5\./)
  assert.equal(w.client.state, S.cierreRating)
  // cron closes the job before she answers
  const j = w.job(); j.status = 'cerrado'; j.closedAt = w.now.toISOString(); j.guaranteeUntil = '2026-12-30'
  out = await w.client.tap('rate:5')
  assert.match(lastButtons(out)!.body, /comentario/)
  assert.equal(w.db.ratings[0].score, 5)
})

test('outside an appointment the pro bot still helps; media without a job is refused', async () => {
  const w = new World()
  let pros = await w.proMedia('image', 'media-x')
  assert.match(pros[0].body, /Fuera de una cita solo puedo leer texto/)
  pros = await w.pro('cita')
  assert.match(pros[0].body, /No tienes ninguna cita abierta/)
  pros = await w.pro('disponible mañana 9 a 1')
  assert.match(pros[0].body, /Anotado: mañana/)
})

// en camino / llegué (hito 7) ------------------------------------------------------------------------------

test('the pro says en camino and llegué: the client hears it, the job keeps the marks, repeats are no-ops', async () => {
  const w = new World()
  const j = await w.confirmed()
  let pros = await w.pro('en camino')
  assert.match(pros[0].body, /Le avisamos a Laura que vas en camino/)
  let cli = w.cli.drain()
  assert.equal(cli[0].body, 'Ana va en camino a tu cita de las 10:00 am.')
  assert.ok(j.onWayAt, 'on_way_at stamped')
  assert.equal(j.arrivedAt ?? null, null)

  pros = await w.pro('voy en camino')
  assert.match(pros[0].body, /Ya lo habíamos anotado/)
  assert.equal(w.cli.drain().length, 0)

  cli = await w.client.say('cita')
  assert.match(cli[0].body, /Tu cita con Ana R\. es mañana 10:00 am.*Ana R\. va en camino\./)

  pros = await w.pro('Llegué!')
  assert.match(pros[0].body, /Le avisamos a Laura que llegaste/)
  cli = w.cli.drain()
  assert.equal(cli[0].body, 'Ana llegó.')
  assert.ok(j.arrivedAt, 'arrived_at stamped')
  cli = await w.client.say('cita')
  assert.match(cli[0].body, /Ana R\. ya llegó\./)
  assert.equal(w.db.messages.filter((m) => m.direction === 'bot_a_cliente').length, 2)

  // without an open appointment the words mean nothing
  const v = new World()
  pros = await v.pro('en camino')
  assert.match(pros[0].body, /No tienes ninguna cita abierta/)
})
