import { NextRequest } from 'next/server'
import { sendButtons, sendMessage, verifySignature, lineForPhoneId, parseIncoming, isTextLike, singleNumber, type Incoming, type Line } from '@/lib/whatsapp'
import { clientBot, isClient } from '@/lib/clientes'
import { proBot, isRegisteredPro } from '@/lib/pros'
import { ROLE_BTN, ROLE_MSG, decideRoute, parseRoleChoice, parseRoleSwitch, supabaseRoleDb } from '@/lib/roles'
import {
  getConversation,
  createConversation,
  updateConversation,
  getActiveCategories,
  getActiveZones,
  recordEvent,
  markEventProcessed,
  cedulaTaken,
  insertPro,
  RegistrationError,
  type Conversation,
  type MenuOption,
  type Step,
} from '@/lib/supabase'

type DisplayData = {
  name: string | null
  service: string | null
  specialty: string | null
  rate: string | null
  zone: string | null
  cedula: string | null
}

// Examples shown when asking for a specialty, keyed by category slug. Optional: unknown slugs get a generic hint.
const SPECIALTY_EXAMPLES: Record<string, string> = {
  masaje: 'relajante, deportivo, piedras calientes',
  depilacion: 'cera, depilación facial, tratamientos',
  maquillaje: 'novias, artístico, natural',
  barberia: 'fade, lineups, afeitado clásico',
  peluqueria: 'coloración, keratina, corte',
  unas: 'gel, acrílico, nail art',
}

const KEYCAPS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟']

/** Renders a numbered list the user answers with a number. */
function numbered(options: MenuOption[]): string {
  return options.map((o, i) => `${KEYCAPS[i] ?? `${i + 1}.`} ${o.name}`).join('\n')
}

/** Resolves a numeric answer against the menu the user was shown. */
function pick(options: MenuOption[], text: string): MenuOption | null {
  if (!/^\d{1,2}$/.test(text)) return null
  return options[parseInt(text, 10) - 1] ?? null
}

function displaySpecialty(s: string | null): string {
  return !s || s.toLowerCase() === 'ninguna' ? 'Ninguna' : s
}

function formatCedula(cedula: string): string {
  return `${cedula.slice(0, 3)}-${cedula.slice(3, 10)}-${cedula.slice(10)}`
}

function parseCedula(text: string): string | null {
  const digits = text.replace(/\D/g, '')
  return digits.length === 11 ? digits : null
}

function parsePrice(text: string): string | null {
  const cleaned = text.replace(/[^\d.]/g, '')
  const num = parseFloat(cleaned)
  return isNaN(num) || num <= 0 ? null : cleaned
}

const MSG = {
  welcome: `Bienvenido a Confía, servicios a domicilio.

¿Qué desea hacer?
1️⃣ Registrarme como profesional
2️⃣ Solicitar un servicio`,

  menuFallback: `Por favor responda con 1 para registrarse como profesional o 2 para solicitar un servicio.`,

  ordersComingSoon: `La solicitud de servicios estará disponible próximamente.

Si desea registrarse como profesional, escriba 1.`,

  noCategories: `En este momento no estamos recibiendo registros nuevos. Le avisaremos cuando abramos inscripciones.`,

  noZones: `En este momento no tenemos zonas abiertas para registro. Le avisaremos cuando abramos inscripciones.`,

  professionMenu: (cats: MenuOption[]) => `¿Cuál es su servicio principal?

${numbered(cats)}`,

  professionFallback: (cats: MenuOption[]) => `Responda con el número correspondiente a su servicio:

${numbered(cats)}`,

  askSpecialty: (slug: string | null) => {
    const examples = SPECIALTY_EXAMPLES[slug ?? ''] ?? 'masajes, coloración, uñas gel'
    return `¿Tiene alguna especialidad? Escríbala brevemente (ej. ${examples}) o escriba ninguna.`
  },

  specialtyFallback: `Por favor escriba su especialidad o escriba ninguna.`,

  askPrice: `¿Cuánto cobra por servicio en pesos dominicanos? Solo el número (ejemplo: 1500).`,

  priceFallback: `Por favor escriba un monto válido en pesos dominicanos (solo números, ejemplo: 1500).`,

  askName: `¿Cuál es su nombre completo, tal como aparece en su cédula?`,

  nameFallback: `Por favor escriba su nombre completo.`,

  askZone: (zones: MenuOption[]) => `¿En qué zona ofrece sus servicios?

${numbered(zones)}`,

  zoneFallback: (zones: MenuOption[]) => `Responda con el número de su zona:

${numbered(zones)}`,

  askCedula: `Escriba su número de cédula dominicana (11 dígitos, ejemplo: 00100000000 o 001-0000000-0).`,

  cedulaFallback: `La cédula debe tener 11 dígitos. Escríbala sin guiones o con guiones (ejemplo: 00100000000 o 001-0000000-0).`,

  cedulaTaken: `Esa cédula ya está registrada en Confía con otro número de teléfono. Si es la suya, escriba a nuestro equipo para actualizar su registro. Si fue un error, escriba la cédula correcta.`,

  confirm: (d: DisplayData) =>
    `Verifique sus datos:

Nombre: ${d.name ?? '—'}
Servicio: ${d.service ?? '—'}
Especialidad: ${displaySpecialty(d.specialty)}
Precio por servicio: RD$${d.rate ?? '—'}
Zona: ${d.zone ?? '—'}
Cédula: ${d.cedula ? formatCedula(d.cedula) : '—'}

1️⃣ Confirmar
2️⃣ Corregir nombre
3️⃣ Corregir servicio
4️⃣ Corregir especialidad
5️⃣ Corregir precio
6️⃣ Corregir zona
7️⃣ Corregir cédula
8️⃣ Empezar de nuevo`,

  confirmFallback: `Responda con el número de su opción: 1 confirmar, 2–7 corregir un campo, 8 empezar de nuevo.`,

  askEditName: `Escriba su nombre correcto.`,

  askEditService: (cats: MenuOption[]) => `¿Cuál es su servicio correcto?

${numbered(cats)}`,

  askEditSpecialty: (slug: string | null) => {
    const examples = SPECIALTY_EXAMPLES[slug ?? ''] ?? 'masajes, coloración, uñas gel'
    return `Escriba su especialidad correcta (ej. ${examples}) o escriba ninguna.`
  },

  askEditPrice: `Escriba su precio correcto en pesos dominicanos (solo el número).`,

  askEditZone: (zones: MenuOption[]) => `¿Cuál es su zona correcta?

${numbered(zones)}`,

  askEditCedula: `Escriba su cédula correcta (11 dígitos, ejemplo: 00100000000 o 001-0000000-0).`,

  done: (d: DisplayData) =>
    `Registro confirmado.

Nombre: ${d.name}
Servicio: ${d.service}
Especialidad: ${displaySpecialty(d.specialty)}
Precio por servicio: RD$${d.rate}
Zona: ${d.zone}
Cédula: ${d.cedula ? formatCedula(d.cedula) : '—'}

Le contactaremos en los próximos días.`,

  alreadyRegistered: `Su registro ya fue recibido. Le contactaremos pronto.

Si tiene alguna duda, comuníquese con nuestro equipo.`,

  registrationFailed: `No pudimos guardar su registro en este momento. Por favor responda 1 para intentarlo de nuevo en unos minutos.`,

  nonText: `Solo procesamos mensajes de texto. Por favor escriba su respuesta.`,


  error: `Hubo un problema procesando su mensaje. Por favor intente de nuevo.`,
}

// ---------------------------------------------------------------------------
// Step handlers (pros line)
// ---------------------------------------------------------------------------

type Ctx = { line: Line; phone: string; text: string; conv: Conversation }

/** Loads the category menu, stores it in the session and asks. Returns false if there is nothing to offer. */
async function askCategory(c: Ctx, step: Step, prompt: (cats: MenuOption[]) => string): Promise<boolean> {
  const cats = await getActiveCategories()
  if (cats.length === 0) {
    await sendMessage(c.phone, MSG.noCategories, c.line)
    return false
  }
  await updateConversation(c.line, c.phone, step, { menu: cats })
  await sendMessage(c.phone, prompt(cats), c.line)
  return true
}

async function askZone(c: Ctx, step: Step, prompt: (zones: MenuOption[]) => string): Promise<boolean> {
  const zones = await getActiveZones()
  if (zones.length === 0) {
    await sendMessage(c.phone, MSG.noZones, c.line)
    return false
  }
  await updateConversation(c.line, c.phone, step, { menu: zones })
  await sendMessage(c.phone, prompt(zones), c.line)
  return true
}

async function handleMenu(c: Ctx) {
  if (c.text === '1') {
    await askCategory(c, 'PROFESSION', MSG.professionMenu)
  } else if (c.text === '2') {
    await sendMessage(c.phone, MSG.ordersComingSoon, c.line)
  } else {
    await sendMessage(c.phone, MSG.menuFallback, c.line)
  }
}

async function handleProfession(c: Ctx) {
  const cat = pick(c.conv.menu, c.text)
  if (!cat) {
    await sendMessage(c.phone, MSG.professionFallback(c.conv.menu), c.line)
    return
  }
  await updateConversation(c.line, c.phone, 'SPECIALTY', { service: cat.name, category_id: cat.id, menu: [] })
  await sendMessage(c.phone, MSG.askSpecialty(cat.slug), c.line)
}

async function handleSpecialty(c: Ctx) {
  if (c.text.length < 2) {
    await sendMessage(c.phone, MSG.specialtyFallback, c.line)
    return
  }
  const specialty = c.text.toLowerCase() === 'ninguna' ? 'ninguna' : c.text
  await updateConversation(c.line, c.phone, 'PRICE', { specialty })
  await sendMessage(c.phone, MSG.askPrice, c.line)
}

async function handlePrice(c: Ctx) {
  const rate = parsePrice(c.text)
  if (!rate) {
    await sendMessage(c.phone, MSG.priceFallback, c.line)
    return
  }
  await updateConversation(c.line, c.phone, 'NAME', { rate })
  await sendMessage(c.phone, MSG.askName, c.line)
}

async function handleName(c: Ctx) {
  if (c.text.length < 3) {
    await sendMessage(c.phone, MSG.nameFallback, c.line)
    return
  }
  await updateConversation(c.line, c.phone, 'NAME', { name: c.text })
  await askZone(c, 'ZONE', MSG.askZone)
}

async function handleZone(c: Ctx) {
  const zone = pick(c.conv.menu, c.text)
  if (!zone) {
    await sendMessage(c.phone, MSG.zoneFallback(c.conv.menu), c.line)
    return
  }
  await updateConversation(c.line, c.phone, 'CEDULA', { zone: zone.name, zone_id: zone.id, menu: [] })
  await sendMessage(c.phone, MSG.askCedula, c.line)
}

/** Shared by CEDULA and EDIT_CEDULA: validates format and uniqueness before accepting. */
async function acceptCedula(c: Ctx): Promise<string | null> {
  const cedula = parseCedula(c.text)
  if (!cedula) {
    await sendMessage(c.phone, MSG.cedulaFallback, c.line)
    return null
  }
  if (await cedulaTaken(cedula, c.phone)) {
    await sendMessage(c.phone, MSG.cedulaTaken, c.line)
    return null
  }
  return cedula
}

async function handleCedula(c: Ctx) {
  const cedula = await acceptCedula(c)
  if (!cedula) return
  await updateConversation(c.line, c.phone, 'CONFIRM', { cedula })
  await sendMessage(c.phone, MSG.confirm({ ...c.conv, cedula }), c.line)
}

async function handleConfirm(c: Ctx) {
  const { line, phone, text, conv } = c
  switch (text) {
    case '1':
      try {
        await insertPro(conv)
        await updateConversation(line, phone, 'DONE', { menu: [] })
        await sendMessage(phone, MSG.done(conv), line)
      } catch (err) {
        if (err instanceof RegistrationError && err.reason === 'phone_taken') {
          await updateConversation(line, phone, 'DONE', { menu: [] })
          await sendMessage(phone, MSG.alreadyRegistered, line)
        } else if (err instanceof RegistrationError && err.reason === 'cedula_taken') {
          await updateConversation(line, phone, 'EDIT_CEDULA')
          await sendMessage(phone, MSG.cedulaTaken, line)
        } else {
          console.error('handleConfirm: registration failed', err)
          await sendMessage(phone, MSG.registrationFailed, line)
        }
      }
      return
    case '2':
      await updateConversation(line, phone, 'EDIT_NAME')
      await sendMessage(phone, MSG.askEditName, line)
      return
    case '3':
      await askCategory(c, 'EDIT_SERVICE', MSG.askEditService)
      return
    case '4':
      await updateConversation(line, phone, 'EDIT_SPECIALTY')
      await sendMessage(phone, MSG.askEditSpecialty(slugOf(conv)), line)
      return
    case '5':
      await updateConversation(line, phone, 'EDIT_PRICE')
      await sendMessage(phone, MSG.askEditPrice, line)
      return
    case '6':
      await askZone(c, 'EDIT_ZONE', MSG.askEditZone)
      return
    case '7':
      await updateConversation(line, phone, 'EDIT_CEDULA')
      await sendMessage(phone, MSG.askEditCedula, line)
      return
    case '8':
      await updateConversation(line, phone, 'MENU', {
        service: null, category_id: null, specialty: null, rate: null,
        name: null, zone: null, zone_id: null, cedula: null, menu: [],
      })
      await sendMessage(phone, MSG.welcome, line)
      return
    default:
      await sendMessage(phone, MSG.confirmFallback, line)
  }
}

/** Category slug is not stored in context; derive it from the current menu or the service name. */
function slugOf(conv: Conversation): string | null {
  const fromMenu = conv.menu.find((m) => m.id === conv.categoryId)
  return fromMenu?.slug ?? null
}

async function backToConfirm(c: Ctx, fields: Parameters<typeof updateConversation>[3], patch: Partial<DisplayData>) {
  await updateConversation(c.line, c.phone, 'CONFIRM', fields)
  await sendMessage(c.phone, MSG.confirm({ ...c.conv, ...patch }), c.line)
}

async function handleEditName(c: Ctx) {
  if (c.text.length < 3) return sendMessage(c.phone, MSG.nameFallback, c.line)
  await backToConfirm(c, { name: c.text }, { name: c.text })
}

async function handleEditService(c: Ctx) {
  const cat = pick(c.conv.menu, c.text)
  if (!cat) return sendMessage(c.phone, MSG.professionFallback(c.conv.menu), c.line)
  await backToConfirm(c, { service: cat.name, category_id: cat.id, menu: [] }, { service: cat.name })
}

async function handleEditSpecialty(c: Ctx) {
  if (c.text.length < 2) return sendMessage(c.phone, MSG.specialtyFallback, c.line)
  const specialty = c.text.toLowerCase() === 'ninguna' ? 'ninguna' : c.text
  await backToConfirm(c, { specialty }, { specialty })
}

async function handleEditPrice(c: Ctx) {
  const rate = parsePrice(c.text)
  if (!rate) return sendMessage(c.phone, MSG.priceFallback, c.line)
  await backToConfirm(c, { rate }, { rate })
}

async function handleEditZone(c: Ctx) {
  const zone = pick(c.conv.menu, c.text)
  if (!zone) return sendMessage(c.phone, MSG.zoneFallback(c.conv.menu), c.line)
  await backToConfirm(c, { zone: zone.name, zone_id: zone.id, menu: [] }, { zone: zone.name })
}

async function handleEditCedula(c: Ctx) {
  const cedula = await acceptCedula(c)
  if (!cedula) return
  await backToConfirm(c, { cedula }, { cedula })
}

async function handleDone(c: Ctx) {
  await sendMessage(c.phone, MSG.alreadyRegistered, c.line)
}

// ---------------------------------------------------------------------------
// Shared number (single-number mode, 0026)
// ---------------------------------------------------------------------------

const OK = () => new Response('OK', { status: 200 })
const asText = (m: Incoming, text: string): Incoming => ({ id: m.id, from: m.from, type: 'text', text, replyId: null })

/** Pro registration without the old 1/2 menu: the role question already answered it. */
async function startProRegistration(phone: string, line: Line) {
  const conv = (await getConversation(line, phone)) ?? (await createConversation(line, phone))
  if (conv.step === 'MENU') await routeStep({ line, phone, text: '1', conv })
}

/**
 * Both audiences on one number. Order: an explicit switch ("modo cliente" / "modo profesional"); then the remembered
 * role, or the side the phone is already registered on; a brand-new phone gets the role question with two buttons.
 */
async function handleSharedNumber(message: Incoming, phone: string, line: Line): Promise<Response> {
  const roles = supabaseRoleDb
  const text = message.text ?? ''

  const sw = parseRoleSwitch(text)
  if (sw) {
    await roles.set(phone, sw)
    if (sw === 'cliente') {
      await sendMessage(phone, ROLE_MSG.nowClient, line)
      if (!(await isClient(phone))) await clientBot(asText(message, 'hola'))
    } else {
      await sendMessage(phone, ROLE_MSG.nowPro, line)
      if (!(await proBot(asText(message, 'ayuda')))) await startProRegistration(phone, line)
    }
    return OK()
  }

  const [role, isPro, client] = await Promise.all([roles.get(phone), isRegisteredPro(phone), isClient(phone)])
  const route = decideRoute({ role, isPro, isClient: client, replyId: message.replyId })

  if (route === 'ask') {
    const choice = parseRoleChoice(message)
    if (!choice) {
      await sendButtons(phone, ROLE_MSG.ask, [ROLE_BTN.pro, ROLE_BTN.cliente], line)
      return OK()
    }
    await roles.set(phone, choice)
    if (choice === 'cliente') await clientBot(asText(message, 'hola'))
    else await startProRegistration(phone, line)
    return OK()
  }

  if (!role) await roles.set(phone, route) // inferred from an existing registration: remember it

  if (route === 'cliente') {
    if (message.text || message.replyId || message.media || message.location) await clientBot(message)
    return OK()
  }

  // Pro side: a registered pro gets the pro bot; otherwise she is registering (numbered text menus below).
  if (await proBot(message)) return OK()
  if (!isTextLike(message)) {
    await sendMessage(phone, MSG.nonText, line)
    return OK()
  }
  if (!text) return OK()
  const conv = await getConversation(line, phone)
  if (!conv || conv.step === 'MENU') await startProRegistration(phone, line)
  else await routeStep({ line, phone, text, conv })
  return OK()
}

async function routeStep(c: Ctx) {
  switch (c.conv.step) {
    case 'MENU': return handleMenu(c)
    case 'PROFESSION': return handleProfession(c)
    case 'SPECIALTY': return handleSpecialty(c)
    case 'PRICE': return handlePrice(c)
    case 'NAME': return handleName(c)
    case 'ZONE': return handleZone(c)
    case 'CEDULA': return handleCedula(c)
    case 'CONFIRM': return handleConfirm(c)
    case 'EDIT_NAME': return handleEditName(c)
    case 'EDIT_SERVICE': return handleEditService(c)
    case 'EDIT_SPECIALTY': return handleEditSpecialty(c)
    case 'EDIT_PRICE': return handleEditPrice(c)
    case 'EDIT_ZONE': return handleEditZone(c)
    case 'EDIT_CEDULA': return handleEditCedula(c)
    case 'DONE': return handleDone(c)
  }
}

// ---------------------------------------------------------------------------
// Webhook
// ---------------------------------------------------------------------------

export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl
  const mode = searchParams.get('hub.mode')
  const token = searchParams.get('hub.verify_token')
  const challenge = searchParams.get('hub.challenge')

  if (mode === 'subscribe' && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    console.log('webhook verified')
    return new Response(challenge, { status: 200 })
  }
  if (mode === 'subscribe' && token && token === process.env.WEBHOOK_VERIFY_TOKEN) {
    console.warn('[env] WEBHOOK_VERIFY_TOKEN is deprecated; rename it to WHATSAPP_VERIFY_TOKEN')
    return new Response(challenge, { status: 200 })
  }
  return new Response('Forbidden', { status: 403 })
}

export async function POST(req: NextRequest) {
  // Read the raw body first: the signature is computed over the exact bytes Meta sent.
  const raw = await req.text()
  if (!verifySignature(raw, req.headers.get('x-hub-signature-256'))) {
    console.warn('webhook: invalid signature')
    return new Response('Unauthorized', { status: 401 })
  }

  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return new Response('Bad Request', { status: 400 })
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const value = (body as any)?.entry?.[0]?.changes?.[0]?.value
  // Delivery/read receipts arrive under value.statuses; nothing to do with them yet.
  if (!value?.messages?.length) return new Response('OK', { status: 200 })

  const message = parseIncoming(value.messages[0])
  const phone = message.from
  const line = lineForPhoneId(value?.metadata?.phone_number_id)

  // Idempotency: Meta retries webhooks until it gets a 200. One message id, one reply.
  if (message.id && !(await recordEvent(message.id, line, phone, body))) {
    console.log(`webhook: duplicate message ${message.id} ignored`)
    return new Response('OK', { status: 200 })
  }

  try {
    if (line === 'clientes') {
      // Registration, order, dispatch answers, relay and close: lib/clientes (spec claude/confia-cliente-spec-v1.md §2).
      // Media and locations go through too: inside an appointment the bot forwards them to the pro.
      if (message.text || message.replyId || message.media || message.location) await clientBot(message)
      return new Response('OK', { status: 200 })
    }

    // One number for both audiences (0026): route by who writes, not by which number it arrived on.
    if (singleNumber()) return await handleSharedNumber(message, phone, line)

    // Pros line. A registered pro (any status) gets the pro bot: offers, availability, relay, listo — lib/pros.
    if (await proBot(message)) return new Response('OK', { status: 200 })

    if (!isTextLike(message)) {
      // Someone registering sent media: the registration menus are text only.
      await sendMessage(phone, MSG.nonText, line)
      return new Response('OK', { status: 200 })
    }
    const text = message.text
    if (!text) return new Response('OK', { status: 200 })

    // Anyone else is registering: numbered text menus.
    const conv = await getConversation(line, phone)
    if (!conv) {
      await createConversation(line, phone)
      await sendMessage(phone, MSG.welcome, line)
    } else {
      await routeStep({ line, phone, text, conv })
    }
  } catch (err) {
    console.error('webhook error:', err)
    try { await sendMessage(phone, MSG.error, line) } catch { /* silent */ }
  } finally {
    if (message.id) await markEventProcessed(message.id)
  }

  return new Response('OK', { status: 200 })
}
