// Dates, hours, prices and names as the client sees them (Dominican Spanish, America/Santo_Domingo).

export const TZ = 'America/Santo_Domingo'

/** Calendar date (YYYY-MM-DD) of an instant in Santo Domingo. */
export function dateInTz(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export function formatPrice(price: number | null | undefined): string {
  if (price === null || price === undefined || isNaN(price)) return 'precio por confirmar'
  return `RD$${new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(price)}`
}

/** "3:00 pm" */
export function formatHour(iso: string): string {
  const s = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso))
  return s.replace(' AM', ' am').replace(' PM', ' pm')
}

function weekday(date: string, style: 'long' | 'short'): string {
  return new Intl.DateTimeFormat('es', { timeZone: 'UTC', weekday: style }).format(new Date(`${date}T12:00:00Z`)).replace('.', '')
}

function monthName(date: string, style: 'long' | 'short'): string {
  return new Intl.DateTimeFormat('es', { timeZone: 'UTC', month: style }).format(new Date(`${date}T12:00:00Z`)).replace('.', '')
}

function dayNumber(date: string): number {
  return parseInt(date.slice(8, 10), 10)
}

/** "hoy" · "mañana" · "lun 23 dic" — fits a list row title. */
export function formatDayShort(date: string, today: string): string {
  if (date === today) return 'hoy'
  if (date === addDays(today, 1)) return 'mañana'
  return `${weekday(date, 'short')} ${dayNumber(date)} ${monthName(date, 'short')}`
}

/** "hoy" · "mañana" · "lunes 23 de diciembre" */
export function formatDayLong(date: string, today: string): string {
  if (date === today) return 'hoy'
  if (date === addDays(today, 1)) return 'mañana'
  return `${weekday(date, 'long')} ${dayNumber(date)} de ${monthName(date, 'long')}`
}

/** "mañana 3:00 pm" · "lunes 23 de diciembre, 3:00 pm" */
export function formatWhen(iso: string, today: string): string {
  const date = dateInTz(new Date(iso))
  const day = formatDayLong(date, today)
  return day === 'hoy' || day === 'mañana' ? `${day} ${formatHour(iso)}` : `${day}, ${formatHour(iso)}`
}

export function capitalize(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s
}

/** Lowercase, no accents, single spaces: for matching what the user typed against menu titles. */
export function normalize(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** "Ana Rodríguez" → "Ana"; what the bots use when they speak about someone in a sentence. */
export function firstNameOf(s: string): string {
  return s.trim().split(/\s+/)[0] || s
}

/** "Ana Rodríguez Pérez" → "Ana R." (same rule as pro_public_name() in the database). */
export function publicName(displayName: string | null | undefined): string {
  const parts = (displayName ?? '').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return 'la profesional'
  if (parts.length === 1) return parts[0]
  return `${parts[0]} ${parts[1].charAt(0)}.`
}

/** ISO instant for a local Santo Domingo date + "HH:MM". The DR has no daylight saving: fixed UTC-4. */
export function localToIso(date: string, hhmm: string): string {
  return new Date(`${date}T${hhmm.length === 4 ? '0' + hhmm : hhmm}:00-04:00`).toISOString()
}

/** Day of week (0 = Sunday) of a YYYY-MM-DD date. */
export function dayOfWeek(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay()
}
