// Public profile (spec §3): /pro/{slug}. The link a pro shares; orders from it carry source_ref = pro:{slug}.

import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { supabaseCatalogDb } from '../../../lib/catalogo/db'
import { ProfileView } from '../../../lib/catalogo/ui'
import { dateInTz } from '../../../lib/clientes/format'
import { env } from '../../../lib/env'

export const dynamic = 'force-dynamic'

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params
  const profile = await supabaseCatalogDb.profile(slug)
  if (!profile) return { title: 'Confía' }
  const services = profile.services.map((s) => s.name).join(', ')
  return {
    title: `${profile.publicName} · Confía`,
    description: `${profile.publicName}, profesional verificada${services ? ` de ${services}` : ''}${profile.zone ? ` en ${profile.zone.name}` : ''}. Pide por WhatsApp.`,
  }
}

export default async function ProPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const profile = await supabaseCatalogDb.profile(slug)
  if (!profile) notFound()
  return <ProfileView profile={profile} env={{ clientesNumber: env.whatsappNumberClientes(), today: dateInTz(new Date()) }} />
}
