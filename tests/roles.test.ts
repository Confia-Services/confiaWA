import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decideRoute, parseRoleChoice, parseRoleSwitch, ROLE_BTN } from '../lib/roles'

test('parseRoleChoice: buttons, words and the old 1/2 menu; anything else is not an answer', () => {
  assert.equal(parseRoleChoice({ text: 'Soy profesional', replyId: ROLE_BTN.pro.id }), 'pro')
  assert.equal(parseRoleChoice({ text: 'Quiero un servicio', replyId: ROLE_BTN.cliente.id }), 'cliente')
  assert.equal(parseRoleChoice({ text: '1', replyId: null }), 'pro')
  assert.equal(parseRoleChoice({ text: '2', replyId: null }), 'cliente')
  assert.equal(parseRoleChoice({ text: 'Profesional', replyId: null }), 'pro')
  assert.equal(parseRoleChoice({ text: 'clienta', replyId: null }), 'cliente')
  assert.equal(parseRoleChoice({ text: 'hola', replyId: null }), null)
  assert.equal(parseRoleChoice({ text: 'Quiero pedir Manicure con ana-r', replyId: null }), null)
})

test('parseRoleSwitch: modo / cambiar a, accents ignored, nothing else', () => {
  assert.equal(parseRoleSwitch('modo cliente'), 'cliente')
  assert.equal(parseRoleSwitch('Modo Clienta'), 'cliente')
  assert.equal(parseRoleSwitch('modo profesional'), 'pro')
  assert.equal(parseRoleSwitch('cambiar a pro'), 'pro')
  assert.equal(parseRoleSwitch('soy cliente'), null, 'a plain sentence inside a relay must not switch roles')
  assert.equal(parseRoleSwitch('modo'), null)
})

test('decideRoute: offer buttons → pro; remembered role wins; otherwise the side already registered; else ask', () => {
  assert.equal(decideRoute({ role: 'cliente', isPro: true, isClient: true, replyId: 'offer:si' }), 'pro')
  assert.equal(decideRoute({ role: 'cliente', isPro: true, isClient: true, replyId: null }), 'cliente')
  assert.equal(decideRoute({ role: 'pro', isPro: false, isClient: false, replyId: null }), 'pro', 'chose pro, registration pending')
  assert.equal(decideRoute({ role: null, isPro: true, isClient: false, replyId: null }), 'pro')
  assert.equal(decideRoute({ role: null, isPro: false, isClient: true, replyId: null }), 'cliente')
  assert.equal(decideRoute({ role: null, isPro: true, isClient: true, replyId: null }), 'ask')
  assert.equal(decideRoute({ role: null, isPro: false, isClient: false, replyId: null }), 'ask')
})
