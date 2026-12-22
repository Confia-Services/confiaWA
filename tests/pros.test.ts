// The pro bot: availability from the chat and the parser behind it.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseAvailability } from '../lib/pros/availability'
import { handleProMessage, type ProBotDeps } from '../lib/pros/bot'
import type { Incoming } from '../lib/whatsapp'
import { FakeDb, FakeWa, NOW, TODAY, TOMORROW, WA_ANA, WA_CARLA, sd, bodies } from './fakes'

const today = TODAY // Tuesday 22 dec 2026

test('parseAvailability: days, hours, ranges', () => {
  assert.deepEqual(parseAvailability('disponible mañana 9 a 1', today), { kind: 'set', date: TOMORROW, ranges: [{ start: '09:00', end: '13:00' }] })
  assert.deepEqual(parseAvailability('Libre hoy de 2 a 6', today), { kind: 'set', date: today, ranges: [{ start: '14:00', end: '18:00' }] })
  assert.deepEqual(parseAvailability('disponible 9:30 - 17:00', today), { kind: 'set', date: today, ranges: [{ start: '09:30', end: '17:00' }] })
  assert.deepEqual(parseAvailability('disponible lunes 10am a 4pm', today), { kind: 'set', date: '2026-12-28', ranges: [{ start: '10:00', end: '16:00' }] })
  assert.deepEqual(parseAvailability('disponible martes 8 a 12', today), { kind: 'set', date: today, ranges: [{ start: '08:00', end: '12:00' }] }, 'today is Tuesday')
  assert.deepEqual(parseAvailability('disponible el 24/12 10 a 4', today), { kind: 'set', date: '2026-12-24', ranges: [{ start: '10:00', end: '16:00' }] })
  assert.deepEqual(parseAvailability('disponible 3/1 9 a 12', today), { kind: 'set', date: '2027-01-03', ranges: [{ start: '09:00', end: '12:00' }] }, 'a past day/month rolls to next year')
  assert.deepEqual(parseAvailability('disponible mañana de 9 a 1 y de 3 a 6', today), { kind: 'set', date: TOMORROW, ranges: [{ start: '09:00', end: '13:00' }, { start: '15:00', end: '18:00' }] })
  assert.deepEqual(parseAvailability('disponible mañana 11 a 2', today), { kind: 'set', date: TOMORROW, ranges: [{ start: '11:00', end: '14:00' }] })
  assert.deepEqual(parseAvailability('no disponible mañana', today), { kind: 'clear', date: TOMORROW })
  assert.deepEqual(parseAvailability('ocupada el viernes', today), { kind: 'clear', date: '2026-12-25' })
  assert.deepEqual(parseAvailability('mi disponibilidad', today), { kind: 'show' })
  assert.deepEqual(parseAvailability('Disponibilidad', today), { kind: 'show' })
  assert.deepEqual(parseAvailability('ayuda', today), { kind: 'help' })
  assert.deepEqual(parseAvailability('disponible mañana', today), { kind: 'invalid', reason: 'hours' })
  assert.deepEqual(parseAvailability('disponible mañana 5 a 2', today), { kind: 'invalid', reason: 'hours' })
  assert.equal(parseAvailability('hola buenas', today), null)
})

function world() {
  const db = new FakeDb()
  const wa = new FakeWa()
  const deps: ProBotDeps = { db, wa, now: () => NOW }
  let n = 0
  const say = async (from: string, text: string) => {
    const m: Incoming = { id: `wamid.${++n}`, from, type: 'text', text, replyId: null }
    const handled = await handleProMessage(m, deps)
    return { handled, out: wa.drain() }
  }
  return { db, wa, say }
}

test('an unknown number is not handled (registration flow takes over)', async () => {
  const { say } = world()
  const r = await say('18090009999', 'hola')
  assert.equal(r.handled, false)
  assert.equal(r.out.length, 0)
})

test('verified pro: declare, show, merge and clear availability', async () => {
  const { db, say } = world()
  let r = await say(WA_ANA, 'disponible mañana 9 a 1')
  assert.equal(r.handled, true)
  assert.match(bodies(r.out)[0], /^Anotado: mañana 9:00 am – 1:00 pm\.$/)
  assert.equal(db.blocks.length, 1)
  assert.equal(db.blocks[0].startsAt, sd(TOMORROW, '09:00'))
  assert.equal(db.blocks[0].endsAt, sd(TOMORROW, '13:00'))

  r = await say(WA_ANA, 'disponible mañana de 12 a 3')
  assert.equal(db.blocks.length, 1, 'overlapping blocks merge')
  assert.equal(db.blocks[0].endsAt, sd(TOMORROW, '15:00'))

  r = await say(WA_ANA, 'disponibilidad')
  assert.match(bodies(r.out)[0], /Tu disponibilidad:\nMañana: 9:00 am – 3:00 pm/)

  r = await say(WA_ANA, 'no disponible mañana')
  assert.match(bodies(r.out)[0], /sin disponibilidad mañana/)
  assert.equal(db.blocks.length, 0)
  r = await say(WA_ANA, 'no disponible mañana')
  assert.match(bodies(r.out)[0], /No tenías disponibilidad/)

  r = await say(WA_ANA, 'disponibilidad')
  assert.match(bodies(r.out)[0], /No tienes disponibilidad declarada/)
})

test('unknown text → help; a pending pro is told her registration is under review', async () => {
  const { say } = world()
  let r = await say(WA_ANA, 'buenas, qué tal')
  assert.match(bodies(r.out)[0], /^Soy Confía\. Cuando haya una solicitud/)
  assert.match(bodies(r.out)[0], /\*disponible mañana 9 a 1\*/)
  r = await say(WA_CARLA, 'hola')
  assert.match(bodies(r.out)[0], /^Tu registro está en revisión/)
  r = await say(WA_CARLA, 'disponible hoy 2 a 6')
  assert.match(bodies(r.out)[0], /^Anotado: hoy 2:00 pm – 6:00 pm/)
  r = await say(WA_ANA, 'disponible mañana')
  assert.match(bodies(r.out)[0], /No entendí las horas/)
})
