// Data for the public catalog and profile pages (spec §3). Read-only, behind an interface so the pages' markup can be
// tested with fakes. The pages run on the server with the service role; nothing private ever leaves this module:
// no phone, cédula, legal name, social handles, face photo or pro→client ratings.

import { supabase } from '../supabase'

export type CatalogZone = { id: string; slug: string; name: string; city: string; pros: number }
export type CatalogService = {
  id: string; slug: string; name: string; price: number | null; durationMin: number | null
  categorySlug: string; categoryName: string; categoryColor: string
}

export type CatalogCard = {
  proId: string
  slug: string
  publicName: string
  certified: boolean
  avgRating: number | null
  ratingCount: number
  jobsClosed: number
  /** First bookable start of each of the next days with availability (ISO), soonest first. */
  nextStarts: string[]
  portfolio: string[]
  rank: number
}

export type Review = { score: number; comment: string; month: string }
export type AvailabilityBlock = { startsAt: string; endsAt: string }

export type Profile = {
  proId: string
  slug: string
  publicName: string
  verifiedSince: string | null
  certified: boolean
  avgRating: number | null
  ratingCount: number
  jobsClosed: number
  zone: { id: string; slug: string; name: string; city: string } | null
  services: CatalogService[]
  portfolio: string[]
  reviews: Review[]
  availability: AvailabilityBlock[]
}

export interface CatalogDb {
  zones(): Promise<CatalogZone[]>
  services(): Promise<CatalogService[]>
  /** Cards for a zone + service, ordered by the catalog rule (available that day, newcomers 1 of 3, rating, response). */
  cards(zoneId: string, serviceId: string, date: string): Promise<CatalogCard[]>
  profile(slug: string): Promise<Profile | null>
}

function fail(where: string, error: unknown): never {
  console.error(`[catalogo/db] ${where}:`, error)
  throw new Error(`${where} failed`)
}

const NEXT_DAYS = 7

type ServiceRow = {
  id?: string; slug: string; name: string; price: number | string | null; duration_min: number | null
  category_slug: string; category_name: string; category_color: string
}

function toService(r: ServiceRow): CatalogService {
  return {
    id: r.id ?? '', slug: r.slug, name: r.name, price: r.price == null ? null : Number(r.price), durationMin: r.duration_min,
    categorySlug: r.category_slug, categoryName: r.category_name, categoryColor: r.category_color,
  }
}

export const supabaseCatalogDb: CatalogDb = {
  async zones() {
    const { data, error } = await supabase().rpc('catalog_zones')
    if (error) fail('zones', error)
    return ((data ?? []) as { id: string; slug: string; name: string; city: string; pros: number | string }[])
      .map((z) => ({ id: z.id, slug: z.slug, name: z.name, city: z.city, pros: Number(z.pros) }))
  },

  async services() {
    const { data, error } = await supabase().rpc('catalog_services')
    if (error) fail('services', error)
    return ((data ?? []) as ServiceRow[]).map(toService)
  },

  async cards(zoneId, serviceId, date) {
    const { data, error } = await supabase().rpc('catalog_pros', { p_zone: zoneId, p_service: serviceId, p_date: date })
    if (error) fail('cards', error)
    const rows = (data ?? []) as {
      pro_id: string; slug: string; public_name: string; certified: boolean; avg_rating: number | string | null
      rating_count: number | string; jobs_closed: number | string; portfolio_3: string[]; rank: number
    }[]
    const cards: CatalogCard[] = []
    for (const r of rows) {
      const { data: starts, error: e2 } = await supabase().rpc('catalog_next_starts', {
        p_zone: zoneId, p_service: serviceId, p_pro: r.pro_id, p_from: date, p_days: NEXT_DAYS,
      })
      if (e2) fail('cards next starts', e2)
      cards.push({
        proId: r.pro_id, slug: r.slug, publicName: r.public_name, certified: !!r.certified,
        avgRating: r.avg_rating == null ? null : Number(r.avg_rating), ratingCount: Number(r.rating_count ?? 0), jobsClosed: Number(r.jobs_closed ?? 0),
        nextStarts: ((starts ?? []) as { starts_at: string }[]).map((s) => new Date(s.starts_at).toISOString()),
        portfolio: r.portfolio_3 ?? [], rank: r.rank,
      })
    }
    return cards.sort((a, b) => a.rank - b.rank)
  },

  async profile(slug) {
    const { data, error } = await supabase().rpc('catalog_profile', { p_slug: slug })
    if (error) fail('profile', error)
    const r = ((data ?? []) as Record<string, unknown>[])[0]
    if (!r) return null
    return {
      proId: String(r.pro_id), slug: String(r.slug), publicName: String(r.public_name),
      verifiedSince: (r.verified_since as string | null) ?? null, certified: !!r.certified,
      avgRating: r.avg_rating == null ? null : Number(r.avg_rating), ratingCount: Number(r.rating_count ?? 0), jobsClosed: Number(r.jobs_closed ?? 0),
      zone: r.zone_id ? { id: String(r.zone_id), slug: String(r.zone_slug), name: String(r.zone_name), city: String(r.zone_city) } : null,
      services: ((r.services ?? []) as ServiceRow[]).map(toService),
      portfolio: (r.portfolio ?? []) as string[],
      reviews: ((r.reviews ?? []) as { score: number; comment: string; month: string }[]).map((x) => ({ score: Number(x.score), comment: x.comment, month: x.month })),
      availability: ((r.availability ?? []) as { starts_at: string; ends_at: string }[])
        .map((b) => ({ startsAt: new Date(b.starts_at).toISOString(), endsAt: new Date(b.ends_at).toISOString() })),
    }
  },
}
