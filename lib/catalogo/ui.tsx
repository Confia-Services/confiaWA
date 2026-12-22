// Markup of the public catalog and profile pages (spec §3). Pure React, no Next imports, so tests can render it with
// react-dom/server. Mobile first, Spanish, intermediation language throughout (CLAUDE.md §7). No face photos.

import type { CatalogCard, CatalogService, CatalogZone, Profile } from './db'
import { catalogPath, orderLink, profilePath } from './links'
import { addDays, capitalize, dateInTz, formatDayLong, formatDayShort, formatHour, formatPrice, formatWhen } from '../clientes/format'

export type PageEnv = {
  /** Clientes WhatsApp number (digits). Without it the order buttons are not rendered. */
  clientesNumber?: string
  today: string
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

export function ratingLabel(avg: number | null, count: number, closed: number): string {
  if (avg == null || count === 0) return 'Nueva en Confía'
  const jobs = closed === 1 ? '1 trabajo' : `${closed} trabajos`
  return `★ ${avg.toFixed(1)} · ${jobs}`
}

/** "Disponible hoy 3:00 pm · mañana 10:00 am" from the first starts of the next days. */
export function availabilityLabel(nextStarts: string[], today: string): string {
  if (!nextStarts.length) return 'Sin horas libres esta semana'
  return `Disponible ${nextStarts.slice(0, 2).map((s) => formatWhen(s, today)).join(' · ')}`
}

function Badges({ certified }: { certified: boolean }) {
  return (
    <p className="badges">
      <span className="badge verified">✓ Verificada</span>
      {certified && <span className="badge certified">Certificada INFOTEP</span>}
    </p>
  )
}

function Photos({ urls, alt }: { urls: string[]; alt: string }) {
  if (!urls.length) return <p className="muted">Portafolio en revisión.</p>
  return (
    <ul className="photos">
      {urls.map((u, i) => (
        <li key={u + i}><img src={u} alt={`${alt}, trabajo ${i + 1}`} loading="lazy" /></li>
      ))}
    </ul>
  )
}

function OrderButton({ env, serviceName, slug, label }: { env: PageEnv; serviceName: string; slug: string; label: string }) {
  const href = orderLink(env.clientesNumber, serviceName, slug)
  if (!href) return null
  return <a className="btn" href={href} rel="noopener">{label}</a>
}

export function Footer() {
  return (
    <footer className="foot">
      <p>Confía te pone en contacto con profesionales verificadas: cédula, antecedentes, referencias y portafolio revisados. Tú acuerdas la cita con ella por WhatsApp; el pago es directo al terminar.</p>
    </footer>
  )
}

// ---------------------------------------------------------------------------
// /pros
// ---------------------------------------------------------------------------

export function Card({ card, service, env }: { card: CatalogCard; service: CatalogService; env: PageEnv }) {
  const first = card.publicName.split(' ')[0]
  return (
    <article className="card">
      <header>
        <h2><a href={profilePath(card.slug)}>{card.publicName}</a></h2>
        <Badges certified={card.certified} />
        <p className="rating">{ratingLabel(card.avgRating, card.ratingCount, card.jobsClosed)}</p>
      </header>
      <Photos urls={card.portfolio} alt={card.publicName} />
      <p className={card.nextStarts.length ? 'avail' : 'avail muted'}>{availabilityLabel(card.nextStarts, env.today)}</p>
      <div className="actions">
        <OrderButton env={env} serviceName={service.name} slug={card.slug} label={`Pedir con ${first}`} />
        <a className="link" href={profilePath(card.slug)}>Ver perfil</a>
      </div>
    </article>
  )
}

export function CatalogView({ zone, service, date, cards, env }: { zone: CatalogZone; service: CatalogService; date: string; cards: CatalogCard[]; env: PageEnv }) {
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(env.today, i))
  return (
    <main className="wrap" style={{ ['--accent' as string]: service.categoryColor }}>
      <header className="top">
        <p className="brand"><span className="c">C</span> Confía</p>
        <h1>{service.name} en {zone.name}</h1>
        <p className="sub">{service.categoryName} · {formatPrice(service.price)} con desplazamiento incluido · {zone.city}</p>
      </header>
      <nav className="days" aria-label="Día">
        {days.map((d) => (
          <a key={d} href={catalogPath(service.slug, zone.slug, d)} className={d === date ? 'day on' : 'day'}>{capitalize(formatDayShort(d, env.today))}</a>
        ))}
      </nav>
      {cards.length === 0 ? (
        <section className="empty">
          <h2>Pronto</h2>
          <p>Todavía no hay profesionales verificadas de {service.name} en {zone.name}. Escríbenos por WhatsApp y te avisamos cuando abramos.</p>
        </section>
      ) : (
        <section className="cards">
          {cards.map((c) => <Card key={c.proId} card={c} service={service} env={env} />)}
        </section>
      )}
      <Footer />
    </main>
  )
}

/** /pros without a valid service + zone: pick them. */
export function PickerView({ zones, services, serviceSlug, zoneSlug }: { zones: CatalogZone[]; services: CatalogService[]; serviceSlug?: string | null; zoneSlug?: string | null }) {
  const byCategory = new Map<string, CatalogService[]>()
  for (const s of services) byCategory.set(s.categoryName, [...(byCategory.get(s.categoryName) ?? []), s])
  const cities = [...new Set(zones.map((z) => z.city))]
  return (
    <main className="wrap">
      <header className="top">
        <p className="brand"><span className="c">C</span> Confía</p>
        <h1>Profesionales de belleza a domicilio</h1>
        <p className="sub">Elige el servicio y tu sector.</p>
      </header>
      <section className="pick">
        <h2>Servicio</h2>
        {[...byCategory.entries()].map(([cat, list]) => (
          <div key={cat} className="group">
            <h3 style={{ ['--accent' as string]: list[0].categoryColor }}>{cat}</h3>
            <ul className="chips">
              {list.map((s) => (
                <li key={s.slug}><a className={s.slug === serviceSlug ? 'chip on' : 'chip'} href={catalogPath(s.slug, zoneSlug)}>{s.name} · {formatPrice(s.price)}</a></li>
              ))}
            </ul>
          </div>
        ))}
        <h2>Sector</h2>
        {cities.map((city) => (
          <div key={city} className="group">
            <h3>{city}</h3>
            <ul className="chips">
              {zones.filter((z) => z.city === city).map((z) => (
                <li key={z.slug}><a className={z.slug === zoneSlug ? 'chip on' : 'chip'} href={catalogPath(serviceSlug, z.slug)}>{z.name}</a></li>
              ))}
            </ul>
          </div>
        ))}
      </section>
      <Footer />
    </main>
  )
}

// ---------------------------------------------------------------------------
// /pro/{slug}
// ---------------------------------------------------------------------------

/** Blocks grouped by day: "Mañana · 9:00 am – 1:00 pm". */
export function availabilityByDay(blocks: { startsAt: string; endsAt: string }[], today: string): { day: string; ranges: string }[] {
  const map = new Map<string, string[]>()
  for (const b of blocks) {
    const day = dateInTz(new Date(b.startsAt))
    map.set(day, [...(map.get(day) ?? []), `${formatHour(b.startsAt)} – ${formatHour(b.endsAt)}`])
  }
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, r]) => ({ day: capitalize(formatDayLong(day, today)), ranges: r.join(', ') }))
}

export function ProfileView({ profile, env }: { profile: Profile; env: PageEnv }) {
  const accent = profile.services[0]?.categoryColor ?? '#1f3a5f'
  const days = availabilityByDay(profile.availability, env.today)
  const first = profile.publicName.split(' ')[0]
  return (
    <main className="wrap" style={{ ['--accent' as string]: accent }}>
      <header className="top">
        <p className="brand"><a href="/pros"><span className="c">C</span> Confía</a></p>
        <h1>{profile.publicName}</h1>
        <Badges certified={profile.certified} />
        <p className="rating">{ratingLabel(profile.avgRating, profile.ratingCount, profile.jobsClosed)}{profile.zone ? ` · ${profile.zone.name}, ${profile.zone.city}` : ''}</p>
      </header>

      <section>
        <h2>Trabajos</h2>
        <Photos urls={profile.portfolio} alt={profile.publicName} />
      </section>

      <section>
        <h2>Servicios</h2>
        {profile.services.length === 0 ? <p className="muted">Sin servicios activos por ahora.</p> : (
          <ul className="services">
            {profile.services.map((s) => (
              <li key={s.slug}>
                <div>
                  <strong>{s.name}</strong>
                  <span className="muted"> · {formatPrice(s.price)}{s.durationMin ? ` · ${s.durationMin} min` : ''}</span>
                </div>
                <OrderButton env={env} serviceName={s.name} slug={profile.slug} label={`Pedir con ${first}`} />
              </li>
            ))}
          </ul>
        )}
        <p className="muted small">Precio con desplazamiento incluido; se paga directo a la profesional al terminar.</p>
      </section>

      <section>
        <h2>Disponibilidad esta semana</h2>
        {days.length === 0 ? <p className="muted">Sin horas declaradas esta semana. Pide igual y buscamos una hora contigo.</p> : (
          <ul className="avail-list">
            {days.map((d) => <li key={d.day}><strong>{d.day}</strong> · {d.ranges}</li>)}
          </ul>
        )}
      </section>

      <section>
        <h2>Reseñas</h2>
        {profile.reviews.length === 0 ? <p className="muted">Todavía sin reseñas publicadas.</p> : (
          <ul className="reviews">
            {profile.reviews.map((r, i) => (
              <li key={i}><span className="stars">{'★'.repeat(r.score)}</span> <span className="muted small">{r.month}</span><p>{r.comment}</p></li>
            ))}
          </ul>
        )}
      </section>
      <Footer />
    </main>
  )
}
