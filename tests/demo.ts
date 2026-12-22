// Not a test: prints the whole client + pro journey as a WhatsApp transcript, using the same fakes the tests use.
// `npm run demo` — handy to read what each side sees without touching Meta or Supabase.

import { Conversation, FakeDb, FakeMedia, FakeWa, NOW, TOMORROW, WA_ANA, sd, type Sent } from './fakes'
import { Dispatcher } from '../lib/despacho/dispatcher'
import { Relay } from '../lib/relay/relay'
import { Reminders } from '../lib/recordatorios/reminders'
import { handleProMessage } from '../lib/pros/bot'
import type { Incoming } from '../lib/whatsapp'

const CLIENT = '18090005555'

const db = new FakeDb()
const cli = new FakeWa()
const pros = new FakeWa()
const team: string[] = []
let now = NOW
db.clock = () => now
db.seedNacoTomorrow()
db.payouts['p-ana'] = { bank: 'Banreservas', accountType: 'ahorros', accountNumber: '9600000000', holderName: 'Ana Rodríguez' }

const alertTeam = async (t: string) => { team.push(t) }
const dispatcher = new Dispatcher({
  db, pros: { text: (to, b) => pros.text(to, b), buttons: (to, b, bt) => pros.buttons(to, b, bt) },
  clientes: cli, now: () => now, alertTeam, catalogBaseUrl: 'https://confia.example',
})
const relay = new Relay({ db, pros, clientes: cli, media: new FakeMedia(), now: () => now, alertTeam })
const client = new Conversation(CLIENT, { db, wa: cli, now: () => now, alertTeam, dispatch: dispatcher, relay, catalogBaseUrl: 'https://confia.example', notifyPro: (to, t) => pros.text(to, t) })
const proDeps = { db, wa: pros, now: () => now, offerReply: (p: { id: string; phone: string }, t: string) => dispatcher.onProReply(p, t), relay, alertTeam }
const reminders = new Reminders({ db, pros, clientes: cli, now: () => now })
let n = 0

function show(side: 'CLIENTA' | 'PRO', sent: Sent[]) {
  for (const s of sent) {
    const extra =
      s.kind === 'buttons' ? `\n      [${s.buttons.map((b) => b.title).join('] [')}]` :
      s.kind === 'list' ? `\n      ▾ ${s.label}: ${s.sections.flatMap((x) => x.rows.map((r) => r.title)).join(' · ')}` :
      s.kind === 'image' ? `\n      🖼 ${s.url}` :
      s.kind === 'media' ? `\n      📎 ${s.mediaKind} ${s.mediaId}` : ''
    console.log(`  ${side} ◀ ${s.body.replace(/\n/g, '\n      ')}${extra}`)
  }
}
function say(side: 'CLIENTA' | 'PRO', text: string) { console.log(`\n  ${side} ▶ ${text}`) }

async function clienta(text: string, replyId?: string) {
  say('CLIENTA', replyId ? `[${text}]` : text)
  const out = replyId ? await client.tap(replyId, text) : await client.say(text)
  show('CLIENTA', out); show('PRO', pros.drain()); flushTeam()
}
async function clientaImg(id: string, caption = '') {
  say('CLIENTA', `📷 foto${caption ? ` "${caption}"` : ''}`)
  show('CLIENTA', await client.media('image', id, caption)); show('PRO', pros.drain())
}
async function pro(text: string, media?: { kind: 'image'; id: string }, replyId?: string) {
  say('PRO', media ? `📷 foto${text ? ` "${text}"` : ''}` : replyId ? `[${text}]` : text)
  const m: Incoming = {
    id: `wamid.p${++n}`, from: WA_ANA, type: media ? 'image' : replyId ? 'interactive' : 'text', text, replyId: replyId ?? null,
    ...(media ? { media: { kind: media.kind, id: media.id, mimeType: 'image/jpeg', caption: text } } : {}),
  }
  await handleProMessage(m, proDeps)
  show('PRO', pros.drain()); show('CLIENTA', cli.drain()); flushTeam()
}
function flushTeam() { for (const t of team.splice(0)) console.log(`  EQUIPO ◀ ${t.replace(/\n/g, ' · ')}`) }
function at(iso: string, label: string) { now = new Date(iso); console.log(`\n—— ${label} ——`) }

async function main() {
  console.log('══ 1. Registro y pedido (línea Clientes) ══')
  await clienta('Hola')
  await clienta('Laura')
  await clienta('Acepto', 'consent:ok')
  await clienta('Uñas', 'cat:c-unas')
  await clienta('Manicure', 'svc:s-mani')
  await clienta('Naco', 'zone:z-naco')
  await clienta('Av. Lope de Vega 29, apto 3A')
  await clienta('Primera disponible', 'path:auto')
  await clienta('Mañana', 'day:tomorrow')
  await clienta('10:00 am', `hour:${sd(TOMORROW, '10:00')}`)
  await clienta('Omitir', 'notes:skip')
  await clienta('Pedir', 'order:go')

  console.log('\n══ 2. Despacho: la oferta llega a Ana (línea Pros) y ella acepta ══')
  await pro('sí')

  at(sd(TOMORROW, '08:01'), 'mañana 8:01 am · tick del minuto: recordatorios')
  const r = await reminders.tick(); console.log(`  (tick → ${JSON.stringify(r)})`)
  show('CLIENTA', cli.drain()); show('PRO', pros.drain())

  console.log('\n══ 3. Relay: hablan sin verse el número ══')
  at(sd(TOMORROW, '09:30'), 'mañana 9:30 am')
  await clienta('Hola Ana, el portero te abre, apto 3A')
  await pro('Perfecto, salgo ahora')
  await pro('en camino')
  await clienta('mi número es 809-555-1234 por si acaso')
  await pro('llegué')
  await clienta('cita')

  console.log('\n══ 4. Cierre: fotos, listo, rating, propina; la pro califica y marca el pago ══')
  at(sd(TOMORROW, '11:05'), 'mañana 11:05 am')
  await pro('', { kind: 'image', id: 'media-1' })
  await pro('listo')
  await clienta('★★★★★ 5', 'rate:5')
  await clienta('Quedó perfecto, muy puntual')
  await clienta('cuenta')
  await clienta('200')
  await pro('5')
  await pro('Sí, pagó', undefined, 'pay:pago')
  console.log('\n══ 5. Segunda vez: clienta conocida ══')
  at(sd('2026-12-30', '12:00'), '30 dic · la clienta vuelve')
  await clienta('hola')
  await clienta('Lo mismo de antes', 'start:repeat')
}

main().catch((e) => { console.error(e); process.exit(1) })
