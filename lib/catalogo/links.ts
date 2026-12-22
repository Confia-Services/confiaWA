// Links between the catalog pages and the WhatsApp bot (spec §3). The order button opens the Clientes line with the
// exact text the bot recognises as a deep link (lib/clientes/bot.ts parseEntryHint): "Quiero pedir {servicio} con {slug}".

export function orderText(serviceName: string, proSlug: string): string {
  return `Quiero pedir ${serviceName} con ${proSlug}`
}

/** wa.me link to the Clientes number (digits, no +). Null when the number is not configured. */
export function orderLink(clientesNumber: string | undefined, serviceName: string, proSlug: string): string | null {
  const digits = (clientesNumber ?? '').replace(/\D/g, '')
  if (!digits) return null
  return `https://wa.me/${digits}?text=${encodeURIComponent(orderText(serviceName, proSlug))}`
}

/** Path of the catalog page for a service + zone (+ day). */
export function catalogPath(serviceSlug?: string | null, zoneSlug?: string | null, date?: string | null): string {
  const q = new URLSearchParams()
  if (serviceSlug) q.set('servicio', serviceSlug)
  if (zoneSlug) q.set('zona', zoneSlug)
  if (date) q.set('dia', date)
  const s = q.toString()
  return s ? `/pros?${s}` : '/pros'
}

export function profilePath(slug: string): string {
  return `/pro/${encodeURIComponent(slug)}`
}

/** YYYY-MM-DD or nothing: anything else falls back to today. */
export function parseDay(raw: string | string[] | undefined, today: string): string {
  const v = Array.isArray(raw) ? raw[0] : raw
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return today
  return v < today ? today : v
}
