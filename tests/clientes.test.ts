import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Conversation, bodies, buttonIds, lastButtons, lastList, rowIds, sd, TODAY, TOMORROW, SVC_MANICURE } from './fakes'
import { S } from '../lib/clientes/bot'
import { formatDayShort, formatHour, formatPrice, formatWhen, publicName } from '../lib/clientes/format'

// Formatting ------------------------------------------------------------------------------------

test('format: prices, hours, days and public names', () => {
  assert.equal(formatPrice(1400), 'RD$1,400')
  assert.equal(formatPrice(null), 'precio por confirmar')
  assert.equal(formatHour(sd(TOMORROW, '15:00')), '3:00 pm')
  assert.equal(formatHour(sd(TOMORROW, '9:30')), '9:30 am')
  assert.equal(formatDayShort(TODAY, TODAY), 'hoy')
  assert.equal(formatDayShort(TOMORROW, TODAY), 'mañana')
  assert.equal(formatDayShort('2026-12-25', TODAY), 'vie 25 dic')
  assert.equal(formatWhen(sd(TOMORROW, '15:00'), TODAY), 'mañana 3:00 pm')
  assert.equal(formatWhen(sd('2026-12-28', '10:00'), TODAY), 'lunes 28 de diciembre, 10:00 am')
  assert.equal(publicName('Ana Rodríguez Pérez'), 'Ana R.')
  assert.equal(publicName('Cher'), 'Cher')
})

// New client, end to end ---------------------------------------------------------------------------

test('new client: name → consent → service → zone → address → path → day → hour → notes → summary → request', async () => {
  const c = new Conversation()
  c.db.seedNacoTomorrow()

  let out = await c.say('Hola')
  assert.match(bodies(out)[0], /¿Cómo te llamas\?/)
  assert.equal(c.state, S.nombre)

  out = await c.say('x')
  assert.match(bodies(out)[0], /Dime tu nombre/)

  out = await c.say('maría')
  assert.equal(c.state, S.consentimiento)
  assert.match(bodies(out)[0], /Mucho gusto, María/)
  assert.deepEqual(buttonIds(out), ['consent:ok', 'consent:info'])

  out = await c.say('¿para qué?')
  assert.match(bodies(out)[0], /necesitamos que aceptes/)
  assert.equal(c.db.clients.size, 0, 'no client row until she accepts')

  out = await c.tap('consent:info', 'Más información')
  assert.match(bodies(out)[0], /nunca tu teléfono/)
  assert.deepEqual(buttonIds(out), ['consent:ok', 'consent:info'])

  out = await c.tap('consent:ok', 'Acepto')
  assert.equal(c.db.clients.size, 1)
  assert.equal(c.state, S.categoria)
  assert.deepEqual(rowIds(out), ['cat:c-unas', 'cat:c-maq'])
  assert.equal(c.ctx.client_id, 'cli-1')

  out = await c.tap('cat:c-unas', 'Uñas')
  assert.equal(c.state, S.servicio)
  const svcList = lastList(out)!
  assert.deepEqual(svcList.sections[0].rows.map((r) => r.description), ['RD$700 · 60 min', 'RD$1,400 · 110 min'])

  out = await c.say('1') // typed number works like a tap
  assert.equal(c.ctx.service_id, 's-mani')
  assert.equal(c.state, S.sector)
  const zoneList = lastList(out)!
  assert.deepEqual(zoneList.sections.map((s) => s.title), ['Santo Domingo', 'Santiago de los Caballeros'])

  out = await c.tap('zone:z-naco', 'Naco')
  assert.equal(c.state, S.direccion)
  assert.match(bodies(out)[0], /Dirección exacta/)

  out = await c.say('Calle 7 #12, Torre Alba, apto 4B. Portero: Juan')
  assert.equal(c.db.addressRows.length, 1)
  assert.equal(c.db.addressRows[0].label, 'Casa')
  // Catalog base URL not configured → path is auto and the bot goes straight to the day.
  assert.equal(c.ctx.path, 'auto')
  assert.equal(c.state, S.dia)
  assert.deepEqual(buttonIds(out), ['day:today', 'day:tomorrow', 'day:other'])

  out = await c.tap('day:tomorrow', 'Mañana')
  assert.equal(c.state, S.hora)
  const hours = lastList(out)!
  const ids = hours.sections[0].rows.map((r) => r.id)
  assert.equal(ids.length, 10, '9 hours + Más horas')
  assert.equal(ids[9], 'hour:more')
  assert.equal(hours.sections[0].rows[0].title, '9:00 am')

  out = await c.tap('hour:more', 'Más horas')
  const page2 = lastList(out)!.sections[0].rows
  assert.equal(page2[0].title, '1:30 pm')
  assert.ok(!page2.some((r) => r.id === 'hour:more'), 'last page has no "more"')

  const three = sd(TOMORROW, '15:00')
  out = await c.tap(`hour:${three}`, '3:00 pm')
  assert.equal(c.ctx.requested_at, three)
  assert.equal(c.state, S.notas)
  assert.deepEqual(buttonIds(out), ['notes:skip'])

  out = await c.say('Es para una boda')
  assert.equal(c.state, S.resumen)
  const summary = lastButtons(out)!
  assert.match(summary.body, /Manicure · mañana 3:00 pm · Naco · RD\$700/)
  assert.match(summary.body, /Pagas directo a la profesional/)
  assert.match(summary.body, /Notas: Es para una boda/)
  assert.deepEqual(buttonIds(out), ['order:go', 'order:edit'])

  out = await c.tap('order:go', 'Pedir')
  assert.equal(c.state, S.despacho)
  assert.match(bodies(out)[0], /Buscamos tu profesional/)
  assert.equal(c.db.requests.length, 1)
  const r = c.db.requests[0]
  assert.equal(r.status, 'abierta')
  assert.equal(r.clientId, 'cli-1')
  assert.equal(r.serviceId, 's-mani')
  assert.equal(r.zoneId, 'z-naco')
  assert.equal(r.addressId, 'addr-cli-1-1')
  assert.equal(r.requestedAt, three)
  assert.equal(r.notes, 'Es para una boda')
  assert.equal(r.preferredProId, null)
  assert.equal(r.sourceRef, null)

  // While the team confirms by hand, any message gets the status; "cancelar" asks first.
  out = await c.say('hola?')
  assert.match(bodies(out)[0], /está en proceso/)
  out = await c.say('cancelar')
  assert.deepEqual(buttonIds(out), ['cancel:yes', 'cancel:no'])
  out = await c.tap('cancel:no', 'No')
  assert.equal(c.state, S.despacho)
  out = await c.say('Cancelar')
  out = await c.tap('cancel:yes', 'Sí, cancelar')
  assert.equal(c.db.requests[0].status, 'cancelada')
  assert.equal(c.state, S.idle)
  assert.match(bodies(out)[0], /Pedido cancelado/)
  assert.equal(c.ctx.service_id, undefined, 'order fields cleared')
  assert.equal(c.ctx.client_id, 'cli-1', 'client kept')
})

test('team alert is sent with the request details when configured', async () => {
  const alerts: string[] = []
  const c = new Conversation('18090005556', { alertTeam: async (t) => { alerts.push(t) } })
  c.db.seedNacoTomorrow()
  await c.say('Hola'); await c.say('Laura'); await c.tap('consent:ok')
  await c.tap('cat:c-unas'); await c.tap('svc:s-mani'); await c.tap('zone:z-naco')
  await c.say('Av. Lope de Vega 29, apto 3A'); await c.tap('day:tomorrow'); await c.tap(`hour:${sd(TOMORROW, '10:00')}`)
  await c.tap('notes:skip'); await c.tap('order:go')
  assert.equal(alerts.length, 1)
  assert.match(alerts[0], /Nuevo pedido: Manicure · mañana 10:00 am · Naco/)
  assert.match(alerts[0], /Laura · Av\. Lope de Vega 29/)
  assert.match(alerts[0], /request req-\d+/)
})

// Deep link from the catalog ------------------------------------------------------------------------

test('deep link "Quiero pedir manicure con ana-r": pro and service prefilled, grid limited to her', async () => {
  const c = new Conversation('18090005557')
  c.db.seedNacoTomorrow()

  let out = await c.say('Quiero pedir manicure con ana-r')
  assert.match(bodies(out)[0], /¿Cómo te llamas\?/)
  assert.equal(c.ctx.preferred_pro_id, 'p-ana')
  assert.equal(c.ctx.source_ref, 'pro:ana-r')
  assert.equal(c.ctx.service_id, 's-mani')

  await c.say('Carmen')
  out = await c.tap('consent:ok')
  // Service known → straight to the zone.
  assert.equal(c.state, S.sector)

  await c.tap('zone:z-naco')
  out = await c.say('Calle El Recodo 2, apto 1')
  // Preferred pro → no path question; day buttons.
  assert.equal(c.state, S.dia)

  out = await c.tap('day:tomorrow')
  const rows = lastList(out)!.sections[0].rows
  assert.equal(rows[rows.length - 1].title, '12:30 pm', 'only hours Ana can take (her block ends 1:00 pm)')
  assert.ok(!rows.some((r) => r.id === 'hour:more'))

  await c.tap(`hour:${sd(TOMORROW, '11:00')}`)
  out = await c.tap('notes:skip')
  assert.match(lastButtons(out)!.body, /Con Ana R\./)
  await c.tap('order:go')
  assert.equal(c.db.requests[0].preferredProId, 'p-ana')
  assert.equal(c.db.requests[0].sourceRef, 'pro:ana-r')
})

test('deep link to a pro in another zone: the bot explains and drops her', async () => {
  const c = new Conversation('18090005558')
  c.db.seedNacoTomorrow()
  c.db.offer['z-piantini'] = { 's-mani': 1 }
  await c.say('Quiero pedir manicure con ana-r'); await c.say('Rosa'); await c.tap('consent:ok')
  const out = await c.tap('zone:z-piantini', 'Piantini')
  assert.match(bodies(out)[0], /Ana R\. atiende en Naco/)
  assert.equal(c.ctx.preferred_pro_id, undefined)
  assert.equal(c.state, S.direccion)
})

test('ref tag records the origin without asking', async () => {
  const c = new Conversation('18090005559')
  await c.say('ref:qr-torre-alba')
  assert.equal(c.ctx.source_ref, 'qr-torre-alba')
})

// No offer in the zone ---------------------------------------------------------------------------------

test('no pros for that service in the zone: demand is recorded as sin_oferta', async () => {
  const c = new Conversation('18090005560')
  await c.say('Hola'); await c.say('Pilar'); await c.tap('consent:ok')
  await c.tap('cat:c-maq')
  // Maquillaje has one service in the fake → auto-selected, zone asked next.
  assert.equal(c.ctx.service_id, 's-novia')
  assert.equal(c.state, S.sector)
  let out = await c.tap('zone:z-naco', 'Naco')
  assert.equal(c.state, S.sinOferta)
  assert.match(bodies(out)[0], /no tenemos profesionales de Maquillaje en Naco/)
  assert.deepEqual(buttonIds(out), ['notify:yes', 'notify:other'])

  out = await c.tap('notify:yes', 'Sí, avísenme')
  assert.equal(c.db.requests.length, 1)
  assert.equal(c.db.requests[0].status, 'sin_oferta')
  assert.equal(c.db.requests[0].notifyWhenOpen, true)
  assert.equal(c.db.requests[0].addressId, null)
  assert.equal(c.db.requests[0].requestedAt, null)
  assert.equal(c.state, S.idle)
})

test('"Ver otro servicio" records demand and shows the categories again', async () => {
  const c = new Conversation('18090005561')
  await c.say('Hola'); await c.say('Pilar'); await c.tap('consent:ok')
  await c.tap('cat:c-maq'); await c.tap('zone:z-naco')
  const out = await c.tap('notify:other', 'Ver otro servicio')
  assert.equal(c.db.requests[0].status, 'sin_oferta')
  assert.equal(c.db.requests[0].notifyWhenOpen, false)
  assert.equal(c.state, S.categoria)
  assert.deepEqual(rowIds(out), ['cat:c-unas', 'cat:c-maq'])
})

// Days without availability --------------------------------------------------------------------------------

test('day without hours: shows the days that do have them and lets her pick again', async () => {
  const c = new Conversation('18090005562')
  c.db.seedNacoTomorrow()
  await c.say('Hola'); await c.say('Eva'); await c.tap('consent:ok')
  await c.tap('cat:c-unas'); await c.tap('svc:s-mani'); await c.tap('zone:z-naco'); await c.say('Calle 1 #2, apto 3')
  let out = await c.tap('day:today', 'Hoy')
  assert.match(bodies(out)[0], /Hoy no hay disponibilidad en Naco\. Los días con horas libres son: mañana\./)
  assert.deepEqual(buttonIds(out), ['day:retry'])
  assert.equal(c.state, S.dia)
  out = await c.tap('day:retry', 'Elegir otro día')
  assert.deepEqual(buttonIds(out), ['day:today', 'day:tomorrow', 'day:other'])
  out = await c.tap('day:other', 'Otra fecha')
  const days = lastList(out)!.sections[0].rows
  assert.equal(days.length, 7)
  assert.equal(days[0].title, 'Hoy')
  assert.equal(days[1].title, 'Mañana')
  assert.equal(days[0].id, `day:${TODAY}`)
  out = await c.tap(`day:${TOMORROW}`, 'Mañana')
  assert.equal(c.state, S.hora)
})

test('services that need advance booking never offer "Hoy"', async () => {
  const c = new Conversation('18090005563')
  c.db.offer['z-naco']['s-novia'] = 2
  await c.say('Hola'); await c.say('Eva'); await c.tap('consent:ok')
  await c.tap('cat:c-maq'); await c.tap('zone:z-naco')
  const out = await c.say('Calle 1 #2, apto 3')
  assert.deepEqual(buttonIds(out), ['day:tomorrow', 'day:other'])
})

// Catalog path -----------------------------------------------------------------------------------------------

test('with a catalog URL and enough pros, the client can choose "Ver profesionales" and come back via deep link', async () => {
  const c = new Conversation('18090005564', { catalogBaseUrl: 'https://confia.example' })
  c.db.seedNacoTomorrow()
  await c.say('Hola'); await c.say('Nina'); await c.tap('consent:ok')
  await c.tap('cat:c-unas'); await c.tap('svc:s-mani'); await c.tap('zone:z-naco')
  let out = await c.say('Calle 1 #2, apto 3')
  assert.equal(c.state, S.camino)
  assert.match(lastButtons(out)!.body, /Manicure, RD\$700\. ¿Cómo prefieres\?/)
  assert.deepEqual(buttonIds(out), ['path:auto', 'path:catalog'])

  out = await c.tap('path:catalog', 'Ver profesionales')
  assert.match(bodies(out)[0], /https:\/\/confia\.example\/pros\?servicio=manicure&zona=naco/)
  assert.deepEqual(buttonIds(out), ['path:auto'])
  assert.equal(c.state, S.camino)

  out = await c.say('Quiero pedir Manicure con bea-p')
  assert.equal(c.ctx.preferred_pro_id, 'p-bea')
  assert.equal(c.state, S.dia)
})

// Known client -----------------------------------------------------------------------------------------------

test('known client: greeting, saved addresses offered, request without re-registering', async () => {
  const c = new Conversation('18090005565')
  c.db.seedNacoTomorrow()
  await c.say('Hola'); await c.say('Sofía'); await c.tap('consent:ok')
  await c.tap('cat:c-unas'); await c.tap('svc:s-mani'); await c.tap('zone:z-naco'); await c.say('Calle 1 #2, apto 3')
  await c.tap('day:tomorrow'); await c.tap(`hour:${sd(TOMORROW, '10:00')}`); await c.tap('notes:skip'); await c.tap('order:go')
  c.db.requests[0].status = 'asignada' // the team confirmed it by hand

  let out = await c.say('Hola otra vez')
  assert.match(bodies(out)[0], /¡Hola de nuevo, Sofía!/)
  assert.equal(c.state, S.categoria)
  await c.tap('cat:c-unas'); await c.tap('svc:s-manipedi');
  out = await c.tap('zone:z-naco')
  assert.equal(c.state, S.direccion)
  const rows = lastList(out)!.sections[0].rows
  assert.deepEqual(rows.map((r) => r.id), ['addr:addr-cli-1-1', 'addr:new'])
  assert.equal(rows[0].description, 'Calle 1 #2, apto 3')
  out = await c.tap('addr:addr-cli-1-1', 'Casa')
  assert.equal(c.ctx.address_id, 'addr-cli-1-1')
  assert.equal(c.state, S.dia)
  assert.equal(c.db.clients.size, 1)
})

// Editing ------------------------------------------------------------------------------------------------------

test('"Cambiar algo" → "Día y hora" keeps everything else and returns to the summary', async () => {
  const c = new Conversation('18090005566')
  c.db.seedNacoTomorrow()
  await c.say('Hola'); await c.say('Ana'); await c.tap('consent:ok')
  await c.tap('cat:c-unas'); await c.tap('svc:s-mani'); await c.tap('zone:z-naco'); await c.say('Calle 1 #2, apto 3')
  await c.tap('day:tomorrow'); await c.tap(`hour:${sd(TOMORROW, '10:00')}`); await c.tap('notes:skip')
  let out = await c.tap('order:edit', 'Cambiar algo')
  assert.deepEqual(buttonIds(out), ['edit:service', 'edit:when', 'edit:address'])
  out = await c.tap('edit:when', 'Día y hora')
  assert.equal(c.state, S.dia)
  await c.tap('day:tomorrow')
  out = await c.tap(`hour:${sd(TOMORROW, '16:00')}`)
  assert.equal(c.state, S.resumen, 'notes already answered → straight back to the summary')
  assert.match(lastButtons(out)!.body, /mañana 4:00 pm/)
  assert.equal(c.ctx.address_id, 'addr-cli-1-1')
})

test('"Cambiar algo" → "Dirección" asks zone and address again, then day and hour', async () => {
  const c = new Conversation('18090005567')
  c.db.seedNacoTomorrow()
  await c.say('Hola'); await c.say('Ana'); await c.tap('consent:ok')
  await c.tap('cat:c-unas'); await c.tap('svc:s-mani'); await c.tap('zone:z-naco'); await c.say('Calle 1 #2, apto 3')
  await c.tap('day:tomorrow'); await c.tap(`hour:${sd(TOMORROW, '10:00')}`); await c.tap('notes:skip')
  await c.tap('order:edit')
  await c.tap('edit:address')
  assert.equal(c.state, S.sector)
  await c.tap('zone:z-naco')
  assert.equal(c.state, S.direccion)
  await c.tap('addr:new', 'Otra dirección')
  await c.say('Otra calle 9, apto 2')
  assert.equal(c.db.addressRows.length, 2)
  assert.equal(c.db.addressRows[1].label, 'Dirección 2')
  assert.equal(c.state, S.dia)
})

test('"cancelar" during the order drops it without losing the client', async () => {
  const c = new Conversation('18090005568')
  await c.say('Hola'); await c.say('Ana'); await c.tap('consent:ok'); await c.tap('cat:c-unas')
  const out = await c.say('cancelar')
  assert.match(bodies(out)[0], /lo dejamos aquí/)
  assert.equal(c.state, S.idle)
  assert.equal(c.ctx.client_id, 'cli-1')
  assert.equal(c.ctx.service_id, undefined)
})

test('hour taken between the list and the tap: the list is shown again', async () => {
  const c = new Conversation('18090005569')
  c.db.seedNacoTomorrow()
  await c.say('Hola'); await c.say('Ana'); await c.tap('consent:ok')
  await c.tap('cat:c-unas'); await c.tap('svc:s-mani'); await c.tap('zone:z-naco'); await c.say('Calle 1 #2, apto 3')
  await c.tap('day:tomorrow')
  const gone = sd(TOMORROW, '10:00')
  c.db.starts['z-naco']['s-mani'][TOMORROW] = c.db.starts['z-naco']['s-mani'][TOMORROW].filter((s) => s.iso !== gone)
  const out = await c.tap(`hour:${gone}`, '10:00 am')
  assert.equal(c.state, S.hora)
  assert.ok(!rowIds(out).includes(`hour:${gone}`))
  assert.equal(c.ctx.requested_at, undefined)
})

test('single-service category skips the service list and the price shows in the path question', async () => {
  const c = new Conversation('18090005570', { catalogBaseUrl: 'https://confia.example' })
  c.db.offer['z-naco']['s-novia'] = 3
  c.db.catalog['z-naco:s-novia'] = true
  await c.say('Hola'); await c.say('Ana'); await c.tap('consent:ok')
  await c.tap('cat:c-maq')
  assert.equal(c.ctx.service_name, 'Maquillaje de novia')
  await c.tap('zone:z-naco')
  const out = await c.say('Calle 1 #2, apto 3')
  assert.match(lastButtons(out)!.body, /Maquillaje de novia, RD\$5,000/)
  assert.equal(SVC_MANICURE.price, 700)
})

// Known client, second time (hito 7, §2.13) -----------------------------------------------------------------

/** A closed manicure in Naco with Ana, rated `score`, so "Lo mismo de antes" has something to repeat. */
function seedPastOrder(c: Conversation, score: number) {
  const client = c.db.clients.get(c.from)!
  c.db.addressRows.push({ id: 'addr-past', label: 'Casa', line: 'Av. Lope de Vega 29, apto 3A', zoneId: 'z-naco', zoneName: 'Naco' })
  c.db.requests.push({
    id: 'req-past', clientId: client.id, serviceId: 's-mani', zoneId: 'z-naco', addressId: 'addr-past', requestedAt: sd('2026-12-15', '10:00'),
    notes: null, status: 'asignada', preferredProId: null, sourceRef: null, notifyWhenOpen: false, createdAt: '2026-12-14T12:00:00Z',
    dispatchStartedAt: null, updateSentAt: null, altSentAt: null, paused: false,
  })
  c.db.jobs.push({
    id: 'job-past', requestId: 'req-past', proId: 'p-ana', offerId: 'off-past', status: 'cerrado', scheduledAt: sd('2026-12-15', '10:00'), durationMin: 60,
    cancelledBy: null, completedAt: '2026-12-15T15:00:00Z', closedAt: '2026-12-15T16:00:00Z', guaranteeUntil: '2026-12-22',
  })
  c.db.ratings.push({ jobId: 'job-past', direction: 'cliente_a_pro', score, comment: null })
}

test('known client with a past order: "Lo mismo de antes" prefills service, address and the pro she rated well', async () => {
  const c = new Conversation('18090005575')
  c.db.seedNacoTomorrow(); c.db.seedClient(c.from, 'Marta')
  seedPastOrder(c, 5)

  let out = await c.say('hola')
  assert.equal(c.state, S.inicio)
  assert.match(lastButtons(out)!.body, /¡Hola de nuevo, Marta! La última vez pediste Manicure con Ana R\. en Naco\./)
  assert.deepEqual(buttonIds(out), ['start:repeat', 'start:other'])

  out = await c.tap('start:repeat', 'Lo mismo de antes')
  assert.match(bodies(out)[0], /Ana R\. otra vez, misma dirección\. Solo falta el día y la hora\./)
  assert.equal(c.state, S.dia)
  assert.equal(c.ctx.service_id, 's-mani')
  assert.equal(c.ctx.address_id, 'addr-past')
  assert.equal(c.ctx.preferred_pro_id, 'p-ana')
  assert.equal(c.ctx.source_ref, 'repeat')

  out = await c.tap('day:tomorrow')
  // only Ana's hours (she works until 1:00 pm)
  const hours = rowIds(out).filter((id) => id.startsWith('hour:'))
  assert.ok(hours.length > 0 && hours.every((id) => id < `hour:${sd(TOMORROW, '13:00')}`), `hours filtered to Ana: ${hours.join(',')}`)
  await c.tap(`hour:${sd(TOMORROW, '10:00')}`); await c.tap('notes:skip')
  assert.equal(c.state, S.resumen)
  await c.tap('order:go')
  const r = c.db.requests.find((x) => x.id !== 'req-past')!
  assert.equal(r.preferredProId, 'p-ana')
  assert.equal(r.addressId, 'addr-past')
  assert.equal(r.sourceRef, 'repeat')
})

test('known client: a pro rated 3 is not repeated; "Otro servicio" starts from the categories', async () => {
  const c = new Conversation('18090005576')
  c.db.seedNacoTomorrow(); c.db.seedClient(c.from, 'Marta')
  seedPastOrder(c, 3)
  let out = await c.say('hola')
  assert.match(lastButtons(out)!.body, /pediste Manicure en Naco\./)
  out = await c.tap('start:repeat')
  assert.match(bodies(out)[0], /mismo servicio y misma dirección/)
  assert.equal(c.ctx.preferred_pro_id, undefined)
  assert.equal(c.state, S.dia)

  const d = new Conversation('18090005577')
  d.db.seedNacoTomorrow(); d.db.seedClient(d.from, 'Marta')
  seedPastOrder(d, 5)
  await d.say('hola')
  out = await d.tap('start:other', 'Otro servicio')
  assert.equal(d.state, S.categoria)
  assert.equal(d.ctx.service_id, undefined)
})
