// Public catalog (spec §3): /pros?servicio={slug}&zona={slug}&dia={YYYY-MM-DD}. Server component; reads through the
// service role but only public fields (lib/catalogo/db.ts). Without a valid service + zone it shows the picker.

import type { Metadata } from 'next'
import { supabaseCatalogDb } from '../../lib/catalogo/db'
import { CatalogView, PickerView } from '../../lib/catalogo/ui'
import { parseDay } from '../../lib/catalogo/links'
import { dateInTz } from '../../lib/clientes/format'
import { env } from '../../lib/env'

export const dynamic = 'force-dynamic'

type Params = Record<string, string | string[] | undefined>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null

export async function generateMetadata({ searchParams }: { searchParams: Promise<Params> }): Promise<Metadata> {
  const q = await searchParams
  const service = one(q.servicio)
  const zone = one(q.zona)
  if (!service || !zone) return { title: 'Confía · profesionales de belleza a domicilio' }
  return { title: `Confía · ${service.replace(/_/g, ' ')} en ${zone.replace(/-/g, ' ')}` }
}

export default async function ProsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const q = await searchParams
  const today = dateInTz(new Date())
  const db = supabaseCatalogDb
  const [zones, services] = await Promise.all([db.zones(), db.services()])
  const serviceSlug = one(q.servicio)
  const zoneSlug = one(q.zona)
  const service = services.find((s) => s.slug === serviceSlug)
  const zone = zones.find((z) => z.slug === zoneSlug)
  if (!service || !zone) return <PickerView zones={zones} services={services} serviceSlug={serviceSlug} zoneSlug={zoneSlug} />
  const date = parseDay(q.dia, today)
  const cards = await db.cards(zone.id, service.id, date)
  return <CatalogView zone={zone} service={service} date={date} cards={cards} env={{ clientesNumber: env.whatsappNumberClientes(), today }} />
}
