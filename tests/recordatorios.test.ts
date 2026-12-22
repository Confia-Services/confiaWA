import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Conversation, FakeDb, FakeWa, NOW, TOMORROW, WA_ANA, sd } from './fakes'
import { Dispatcher } from '../lib/despacho/dispatcher'
import { Relay } from '../lib/relay/relay'
import { Reminders } from '../lib/recordatorios/reminders'
import { FakeMedia } from './fakes'

const CLIENT = '18090007777'

class World {
  db = new FakeDb()
  cli = new FakeWa()
  pros = new FakeWa()
  now = NOW
  client: Conversation
  dispatcher: Dispatcher
  relay: Relay
  reminders: Reminders

  constructor(templates = false) {
    this.db.clock = () => this.now
    this.db.seedNacoTomorrow(); this.db.seedClient(CLIENT)
    this.dispatcher = new Dispatcher({
      db: this.db, pros: { text: (to, b) => this.pros.text(to, b), buttons: (to, b, bt) => this.pros.buttons(to, b, bt) },
      clientes: this.cli, now: () => this.now,
    })
    this.relay = new Relay({ db: this.db, pros: this.pros, clientes: this.cli, media: new FakeMedia(), now: () => this.now })
    this.client = new Conversation(CLIENT, { db: this.db, wa: this.cli, now: () => this.now, dispatch: this.dispatcher, relay: this.relay })
    this.reminders = new Reminders({
      db: this.db, pros: this.pros, clientes: this.cli, now: () => this.now,
      templates: templates ? { cita: { name: 'recordatorio_cita', lang: 'es' }, rating: { name: 'recordatorio_rating', lang: 'es' } } : undefined,
    })
  }

  /** Manicure in Naco tomorrow at `hhmm`, Ana accepts. */
  async confirmed(hhmm = '10:00') {
    await this.client.say('hola')
    await this.client.tap('cat:c-unas'); await this.client.tap('svc:s-mani'); await this.client.tap('zone:z-naco')
    await this.client.say('Calle 2 #4'); await this.client.tap('path:auto')
    await this.client.tap('day:tomorrow'); await this.client.tap(`hour:${sd(TOMORROW, hhmm)}`); await this.client.tap('notes:skip')
    await this.client.tap('order:go')
    await this.dispatcher.onProReply({ id: 'p-ana', phone: `+${WA_ANA}` }, 'si')
    this.cli.drain(); this.pros.drain()
    return this.db.jobs[0]
  }

  at(iso: string) { this.now = new Date(iso) }
}

test('appointment reminder: 2 h before, to both lines, once', async () => {
  const w = new World()
  const j = await w.confirmed('10:00')
  w.at(sd(TOMORROW, '07:59'))
  assert.deepEqual(await w.reminders.tick(), { cita: 0, rating: 0, errors: 0 })
  w.at(sd(TOMORROW, '08:01'))
  assert.deepEqual(await w.reminders.tick(), { cita: 1, rating: 0, errors: 0 })
  const cli = w.cli.drain(), pros = w.pros.drain()
  assert.equal(cli[0].body, 'Recordatorio: hoy 10:00 am tienes Manicure con Ana. Si necesitas cambiar algo, escribe aquí.')
  assert.match(pros[0].body, /^Recordatorio: hoy 10:00 am tienes Manicure con Laura en Calle 2 #4\./)
  assert.equal(pros[0].to, WA_ANA)
  assert.ok(j.reminderSentAt)
  w.at(sd(TOMORROW, '08:30'))
  assert.deepEqual(await w.reminders.tick(), { cita: 0, rating: 0, errors: 0 })
})

test('early appointment: the reminder goes the evening before at 7:30 pm; a late booking gets none', async () => {
  const w = new World()
  await w.confirmed('09:00')                     // 2 h before would be 7:00 am → evening before
  w.at(sd('2026-12-22', '19:29'))
  assert.equal((await w.reminders.tick()).cita, 0)
  w.at(sd('2026-12-22', '19:31'))
  assert.equal((await w.reminders.tick()).cita, 1)
  assert.match(w.cli.drain()[0].body, /^Recordatorio: mañana 9:00 am tienes Manicure con Ana\./)

  const v = new World()
  v.at(sd(TOMORROW, '08:30'))                    // booked after the reminder time
  v.db.seedNacoTomorrow()
  await v.confirmed('10:00')
  v.at(sd(TOMORROW, '09:00'))
  assert.equal((await v.reminders.tick()).cita, 0)
})

test('templates when configured: recordatorio_cita on both lines with {con quién, cuándo, servicio}', async () => {
  const w = new World(true)
  await w.confirmed('10:00')
  w.at(sd(TOMORROW, '08:01'))
  await w.reminders.tick()
  const cli = w.cli.drain()[0], pros = w.pros.drain()[0]
  assert.equal(cli.kind, 'template')
  if (cli.kind === 'template') { assert.equal(cli.name, 'recordatorio_cita'); assert.deepEqual(cli.params, ['Ana', 'hoy 10:00 am', 'Manicure']) }
  if (pros.kind === 'template') assert.deepEqual(pros.params, ['Laura', 'hoy 10:00 am', 'Manicure'])
})

test('rating reminder: 12 h after listo, as a 1–5 list (or template), never after the auto-close window', async () => {
  const w = new World()
  const j = await w.confirmed('10:00')
  w.at(sd(TOMORROW, '11:00'))
  j.status = 'activo'
  w.db.photos.push({ jobId: j.id, path: 'x.jpg' })
  assert.equal(await w.relay.listo(w.db.jobs[0] && (await w.db.jobCard(j.id))!), 'ok')
  w.cli.drain()
  w.at(sd(TOMORROW, '22:59'))
  assert.equal((await w.reminders.tick()).rating, 0)
  w.at(sd(TOMORROW, '23:01'))
  assert.deepEqual(await w.reminders.tick(), { cita: 0, rating: 1, errors: 0 })
  const sent = w.cli.drain()[0]
  assert.equal(sent.kind, 'list')
  assert.match(sent.body, /¿Cómo te fue con Ana R\.\? Califica del 1 al 5\./)
  assert.ok(j.ratingReminderSentAt)
  assert.equal((await w.reminders.tick()).rating, 0)

  // she rates after the nudge: the session set by listo still takes the digit
  const out = await w.client.say('5')
  assert.equal(w.db.ratings[0].score, 5)
  assert.ok(out.length > 0)

  // template flavour
  const v = new World(true)
  const k = await v.confirmed('10:00')
  v.at(sd(TOMORROW, '11:00')); k.status = 'activo'; v.db.photos.push({ jobId: k.id, path: 'x.jpg' })
  await v.relay.listo((await v.db.jobCard(k.id))!); v.cli.drain()
  v.at(sd('2026-12-24', '00:00'))               // 13 h later
  await v.reminders.tick()
  const t = v.cli.drain()[0]
  assert.equal(t.kind, 'template')
  if (t.kind === 'template') { assert.equal(t.name, 'recordatorio_rating'); assert.deepEqual(t.params, ['Ana R.']) }
  // past the 24 h window nothing goes out (the cron closes the job)
  const u = new World()
  const m = await u.confirmed('10:00')
  u.at(sd(TOMORROW, '11:00')); m.status = 'activo'; u.db.photos.push({ jobId: m.id, path: 'x.jpg' })
  await u.relay.listo((await u.db.jobCard(m.id))!); u.cli.drain()
  u.at(sd('2026-12-24', '12:00'))
  assert.equal((await u.reminders.tick()).rating, 0)
})
