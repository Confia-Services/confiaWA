import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { parseIncoming, isTextLike, verifySignature } from '../lib/whatsapp'

test('parseIncoming: text, button reply, list reply, template button, media', () => {
  const text = parseIncoming({ id: 'a', from: '1809', type: 'text', text: { body: '  hola  ' } })
  assert.deepEqual(text, { id: 'a', from: '1809', type: 'text', text: 'hola', replyId: null })

  const button = parseIncoming({ id: 'b', from: '1809', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'consent:ok', title: 'Acepto' } } })
  assert.equal(button.text, 'Acepto')
  assert.equal(button.replyId, 'consent:ok')

  const list = parseIncoming({ id: 'c', from: '1809', type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'svc:1', title: 'Manicure', description: 'RD$700' } } })
  assert.equal(list.replyId, 'svc:1')
  assert.equal(list.text, 'Manicure')

  const tpl = parseIncoming({ id: 'd', from: '1809', type: 'button', button: { payload: 'si', text: 'Sí' } })
  assert.equal(tpl.replyId, 'si')
  assert.ok(isTextLike(tpl))

  const audio = parseIncoming({ id: 'e', from: '1809', type: 'audio', audio: { id: 'x' } })
  assert.equal(audio.text, '')
  assert.equal(audio.replyId, null)
  assert.ok(!isTextLike(audio))
})

test('verifySignature: valid, tampered, malformed, and skipped without a secret', () => {
  const body = '{"object":"whatsapp_business_account"}'
  process.env.WHATSAPP_APP_SECRET = 'top-secret'
  const good = 'sha256=' + createHmac('sha256', 'top-secret').update(body).digest('hex')
  assert.equal(verifySignature(body, good), true)
  assert.equal(verifySignature(body + ' ', good), false)
  assert.equal(verifySignature(body, 'sha256=zz'), false)
  assert.equal(verifySignature(body, null), false)
  assert.equal(verifySignature(body, 'md5=abc'), false)
  delete process.env.WHATSAPP_APP_SECRET
  assert.equal(verifySignature(body, null), true, 'no secret configured → check skipped (warned once)')
})

test('one number for both audiences: lineForPhoneId routes everything to pros; two numbers split by phone id', async () => {
  const { lineForPhoneId, singleNumber } = await import('../lib/whatsapp')
  process.env.WHATSAPP_PHONE_ID_PROS = '111'
  delete process.env.WHATSAPP_PHONE_ID_CLIENTES
  assert.ok(singleNumber(), 'unset clientes id → one number')
  assert.equal(lineForPhoneId('111'), 'pros')

  process.env.WHATSAPP_PHONE_ID_CLIENTES = '111'
  assert.ok(singleNumber(), 'same id in both → one number')
  assert.equal(lineForPhoneId('111'), 'pros', 'the pro bot must still be reachable')

  process.env.WHATSAPP_PHONE_ID_CLIENTES = '222'
  assert.ok(!singleNumber())
  assert.equal(lineForPhoneId('222'), 'clientes')
  assert.equal(lineForPhoneId('111'), 'pros')
  assert.equal(lineForPhoneId(undefined), 'pros')
})
