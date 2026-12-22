// Catalog and profile pages (spec §3): markup rendered with fake data, links back to the bot, and what must never
// appear on a public page.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { CatalogView, PickerView, ProfileView, availabilityByDay, availabilityLabel, ratingLabel } from '../lib/catalogo/ui'
import { catalogPath, orderLink, orderText, parseDay, profilePath } from '../lib/catalogo/links'
import { parseEntryHint } from '../lib/clientes/bot'
import type { CatalogCard, CatalogService, CatalogZone, Profile } from '../lib/catalogo/db'
import { TODAY, TOMORROW, sd } from './fakes'

const NUMBER = '18090001000'
const env = { clientesNumber: NUMBER, today: TODAY }

const ZONE: CatalogZone = { id: 'z-naco', slug: 'naco', name: 'Naco', city: 'Santo Domingo', pros: 3 }
const STI: CatalogZone = { id: 'z-sti', slug: 'los-jardines', name: 'Los Jardines', city: 'Santiago de los Caballeros', pros: 0 }
const MANI: CatalogService = { id: 's-mani', slug: 'manicure', name: 'Manicure', price: 700, durationMin: 60, categorySlug: 'unas', categoryName: 'Uñas', categoryColor: '#E91E63' }
const BRUSH: CatalogService = { id: 's-brush', slug: 'brushing', name: 'Brushing', price: 1100, durationMin: 60, categorySlug: 'peluqueria', categoryName: 'Peluquería', categoryColor: '#9C27B0' }

const ANA: CatalogCard = {
  proId: 'p-ana', slug: 'ana-r', publicName: 'Ana R.', certified: true, avgRating: 4.8, ratingCount: 12, jobsClosed: 15,
  nextStarts: [sd(TODAY, '15:00'), sd(TOMORROW, '10:00')], portfolio: ['https://cdn/ana/1.jpg', 'https://cdn/ana/2.jpg', 'https://cdn/ana/3.jpg'], rank: 1,
}
const BEA: CatalogCard = { proId: 'p-bea', slug: 'bea-p', publicName: 'Bea P.', certified: false, avgRating: null, ratingCount: 0, jobsClosed: 0, nextStarts: [], portfolio: [], rank: 2 }

const PROFILE: Profile = {
  proId: 'p-ana', slug: 'ana-r', publicName: 'Ana R.', verifiedSince: '2026-12-01', certified: true, avgRating: 4.8, ratingCount: 12, jobsClosed: 15,
  zone: { id: 'z-naco', slug: 'naco', name: 'Naco', city: 'Santo Domingo' },
  services: [MANI, { ...MANI, id: 's-manipedi', slug: 'manicure_pedicure', name: 'Manicure + pedicure', price: 1400, durationMin: 110 }],
  portfolio: ['https://cdn/ana/1.jpg', 'https://cdn/ana/2.jpg'],
  reviews: [{ score: 5, comment: 'Puntual y muy profesional', month: '2026-12' }],
  availability: [
    { startsAt: sd(TOMORROW, '09:00'), endsAt: sd(TOMORROW, '13:00') },
    { startsAt: sd(TOMORROW, '15:00'), endsAt: sd(TOMORROW, '18:00') },
    { startsAt: sd(TODAY, '16:00'), endsAt: sd(TODAY, '18:00') },
  ],
}

test('links: order text round-trips through the bot deep link; wa.me only with a number; catalog path by slugs', () => {
  const text = orderText('Manicure + pedicure', 'ana-r')
  assert.equal(text, 'Quiero pedir Manicure + pedicure con ana-r')
  assert.deepEqual(parseEntryHint(text), { kind: 'pro', serviceText: 'Manicure + pedicure', slug: 'ana-r' })
  assert.equal(orderLink(NUMBER, 'Manicure', 'ana-r'), 'https://wa.me/18090001000?text=Quiero%20pedir%20Manicure%20con%20ana-r')
  assert.equal(orderLink('+1 (809) 000-1000', 'Manicure', 'ana-r'), 'https://wa.me/18090001000?text=Quiero%20pedir%20Manicure%20con%20ana-r')
  assert.equal(orderLink(undefined, 'Manicure', 'ana-r'), null)
  assert.equal(catalogPath('manicure', 'naco', TOMORROW), `/pros?servicio=manicure&zona=naco&dia=${TOMORROW}`)
  assert.equal(catalogPath(null, 'naco'), '/pros?zona=naco')
  assert.equal(catalogPath(), '/pros')
  assert.equal(profilePath('ana-r'), '/pro/ana-r')
  assert.equal(parseDay(undefined, TODAY), TODAY)
  assert.equal(parseDay('2020-01-01', TODAY), TODAY, 'past days fall back to today')
  assert.equal(parseDay(TOMORROW, TODAY), TOMORROW)
  assert.equal(parseDay(['x'], TODAY), TODAY)
})

test('labels: rating, newcomer, availability across days', () => {
  assert.equal(ratingLabel(4.8, 12, 15), '★ 4.8 · 15 trabajos')
  assert.equal(ratingLabel(5, 1, 1), '★ 5.0 · 1 trabajo')
  assert.equal(ratingLabel(null, 0, 0), 'Nueva en Confía')
  assert.equal(availabilityLabel(ANA.nextStarts, TODAY), 'Disponible hoy 3:00 pm · mañana 10:00 am')
  assert.equal(availabilityLabel([], TODAY), 'Sin horas libres esta semana')
  assert.deepEqual(availabilityByDay(PROFILE.availability, TODAY), [
    { day: 'Hoy', ranges: '4:00 pm – 6:00 pm' },
    { day: 'Mañana', ranges: '9:00 am – 1:00 pm, 3:00 pm – 6:00 pm' },
  ])
})

test('/pros renders cards in rank order with badges, photos, availability and the order button', () => {
  const html = renderToStaticMarkup(<CatalogView zone={ZONE} service={MANI} date={TODAY} cards={[ANA, BEA]} env={env} />)
  assert.match(html, /<h1>Manicure en Naco<\/h1>/)
  assert.match(html, /RD\$700 con desplazamiento incluido/)
  assert.ok(html.indexOf('Ana R.') < html.indexOf('Bea P.'), 'rank order')
  assert.match(html, /✓ Verificada/)
  assert.match(html, /Certificada INFOTEP/)
  assert.match(html, /★ 4\.8 · 15 trabajos/)
  assert.match(html, /Nueva en Confía/)
  assert.equal((html.match(/<img /g) ?? []).length, 3, 'three work photos for Ana, none for Bea')
  assert.match(html, /Portafolio en revisión/)
  assert.match(html, /Disponible hoy 3:00 pm · mañana 10:00 am/)
  assert.match(html, /Sin horas libres esta semana/)
  assert.match(html, /href="https:\/\/wa\.me\/18090001000\?text=Quiero%20pedir%20Manicure%20con%20ana-r"[^>]*>Pedir con Ana</)
  assert.match(html, /href="\/pro\/ana-r"/)
  assert.match(html, new RegExp(`href="/pros\\?servicio=manicure&amp;zona=naco&amp;dia=${TOMORROW}"`), 'day switcher')
  assert.match(html, /te pone en contacto/, 'intermediation language')
  assert.doesNotMatch(html, /1809000010[1-3]|\+1809|photo_url/i, 'nothing private')
})

test('/pros without pros says Pronto; without a number the buttons disappear', () => {
  let html = renderToStaticMarkup(<CatalogView zone={STI} service={BRUSH} date={TODAY} cards={[]} env={env} />)
  assert.match(html, /<h2>Pronto<\/h2>/)
  assert.match(html, /Brushing en Los Jardines/)
  html = renderToStaticMarkup(<CatalogView zone={ZONE} service={MANI} date={TODAY} cards={[ANA]} env={{ today: TODAY }} />)
  assert.doesNotMatch(html, /wa\.me/)
  assert.match(html, /Ver perfil/)
})

test('/pros without parameters shows the picker grouped by category and city', () => {
  const html = renderToStaticMarkup(<PickerView zones={[ZONE, STI]} services={[MANI, BRUSH]} serviceSlug="manicure" zoneSlug={null} />)
  assert.match(html, /<h3[^>]*>Uñas<\/h3>/)
  assert.match(html, /<h3[^>]*>Peluquería<\/h3>/)
  assert.match(html, /class="chip on" href="\/pros\?servicio=manicure">Manicure · RD\$700/)
  assert.match(html, /href="\/pros\?servicio=manicure&amp;zona=naco">Naco/)
  assert.match(html, /<h3>Santiago de los Caballeros<\/h3>/)
})

test('/pro/{slug} renders gallery, services with table price and a button each, week availability and approved reviews', () => {
  const html = renderToStaticMarkup(<ProfileView profile={PROFILE} env={env} />)
  assert.match(html, /<h1>Ana R\.<\/h1>/)
  assert.match(html, /★ 4\.8 · 15 trabajos · Naco, Santo Domingo/)
  assert.equal((html.match(/<img /g) ?? []).length, 2)
  assert.match(html, /<strong>Manicure<\/strong><span class="muted"> · RD\$700 · 60 min<\/span>/)
  assert.match(html, /<strong>Manicure \+ pedicure<\/strong><span class="muted"> · RD\$1,400 · 110 min<\/span>/)
  assert.match(html, /text=Quiero%20pedir%20Manicure%20con%20ana-r/)
  assert.match(html, /text=Quiero%20pedir%20Manicure%20%2B%20pedicure%20con%20ana-r/)
  assert.match(html, /<strong>Mañana<\/strong> · 9:00 am – 1:00 pm, 3:00 pm – 6:00 pm/)
  assert.match(html, /★★★★★/)
  assert.match(html, /Puntual y muy profesional/)
  assert.doesNotMatch(html, /Laura|photo_url|\+1809/i, 'no client names, no face photo, no phones')
  const empty = renderToStaticMarkup(<ProfileView profile={{ ...PROFILE, portfolio: [], reviews: [], availability: [], services: [] }} env={env} />)
  assert.match(empty, /Portafolio en revisión/)
  assert.match(empty, /Todavía sin reseñas publicadas/)
  assert.match(empty, /Sin horas declaradas esta semana/)
  assert.match(empty, /Sin servicios activos/)
})
