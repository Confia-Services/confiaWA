// Parses what a pro types to declare her availability (spec §5b: "mañana de 9 a 1", not slots).
//
//   disponible mañana 9 a 1            → set, one range
//   libre hoy de 2 a 6 y de 7 a 8      → set, two ranges
//   disponible lunes 9:30 - 17:00      → set, next Monday (today if today is Monday)
//   disponible 24/12 10am a 4pm        → set, a date (next year if already past)
//   no disponible mañana · ocupada hoy → clear that day
//   disponibilidad · mi disponibilidad · horario → show
//   ayuda                              → help
//
// Hours without am/pm: 1–7 are afternoon, 8–12 are morning; an end at or before the start is pushed to the afternoon.

import { addDays, dayOfWeek } from '../clientes/format'

export type Range = { start: string; end: string } // "HH:MM" local
export type AvailabilityCommand =
  | { kind: 'set'; date: string; ranges: Range[] }
  | { kind: 'clear'; date: string }
  | { kind: 'show' }
  | { kind: 'help' }
  | { kind: 'invalid'; reason: 'day' | 'hours' }

const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado']
const SET_WORDS = /^(disponible|libre|estoy libre|estoy disponible|puedo|disponibilidad:)\s*/
const CLEAR_WORDS = /^(no disponible|no estoy disponible|no libre|ocupada|no puedo|sin disponibilidad)\b\s*/
const SHOW_WORDS = /^(mi disponibilidad|disponibilidad|mi horario|horario|mis horas)$/
const HOUR = /(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.?\s?m\.?|p\.?\s?m\.?)?/y

/** Lowercase, no accents, single spaces; keeps the characters hours and dates need (: / - .). */
function clean(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ:/.\- –]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function parseAvailability(text: string, today: string): AvailabilityCommand | null {
  const t = clean(text)
  if (!t) return null
  if (t === 'ayuda' || t === 'help' || t === 'menu' || t === 'menú') return { kind: 'help' }
  if (SHOW_WORDS.test(t)) return { kind: 'show' }

  const clear = CLEAR_WORDS.exec(t)
  if (clear) {
    const day = parseDay(t.slice(clear[0].length).trim(), today)
    if (day.rest.trim() !== '') return { kind: 'invalid', reason: 'day' }
    return { kind: 'clear', date: day.date }
  }

  const set = SET_WORDS.exec(t)
  if (!set) return null
  const day = parseDay(t.slice(set[0].length).trim(), today)
  const ranges = parseRanges(day.rest)
  if (!ranges) return { kind: 'invalid', reason: 'hours' }
  return { kind: 'set', date: day.date, ranges }
}

/** Leading day expression; defaults to today. Returns the date and the unparsed remainder. */
function parseDay(s: string, today: string): { date: string; rest: string } {
  let m: RegExpExecArray | null
  if ((m = /^(el\s+)?(hoy|manana|pasado manana)\b\s*/.exec(s))) {
    const n = m[2] === 'hoy' ? 0 : m[2] === 'manana' ? 1 : 2
    return { date: addDays(today, n), rest: s.slice(m[0].length) }
  }
  if ((m = /^(el\s+|este\s+|proximo\s+|el proximo\s+)?(domingo|lunes|martes|miercoles|jueves|viernes|sabado)\b\s*/.exec(s))) {
    const want = WEEKDAYS.indexOf(m[2])
    const diff = (want - dayOfWeek(today) + 7) % 7
    return { date: addDays(today, diff), rest: s.slice(m[0].length) }
  }
  if ((m = /^(el\s+)?(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b\s*/.exec(s))) {
    const d = parseInt(m[2], 10), mo = parseInt(m[3], 10)
    let y = m[4] ? parseInt(m[4], 10) : parseInt(today.slice(0, 4), 10)
    if (y < 100) y += 2000
    let date = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    if (!m[4] && date < today) date = `${y + 1}-${date.slice(5)}`
    return { date, rest: s.slice(m[0].length) }
  }
  return { date: today, rest: s }
}

/** "de 9 a 1 y de 3 a 6" → ranges; null when nothing parses or a range is impossible. */
function parseRanges(s: string): Range[] | null {
  const parts = s.split(/\s*(?:,|\by\b|;)\s*/).map((p) => p.trim()).filter(Boolean)
  if (parts.length === 0) return null
  const out: Range[] = []
  for (const part of parts) {
    const r = parseRange(part)
    if (!r) return null
    out.push(r)
  }
  return out
}

function parseRange(s: string): Range | null {
  const m = /^(?:de\s+|desde\s+)?(.+?)(?:\s+(?:a|al|hasta)\s+|\s*[-–]\s*)(.+)$/.exec(s.replace(/\blas\b/g, ' ').replace(/\s+/g, ' ').trim())
  if (!m) return null
  const a = parseHour(m[1].trim()), b = parseHour(m[2].trim())
  if (!a || !b) return null
  let start = a.minutes, end = b.minutes
  if (a.ampm === null) start = guessAmPm(a.hour, a.min, false)
  if (b.ampm === null) end = guessAmPm(b.hour, b.min, true)
  if (end <= start && b.ampm === null && end + 12 * 60 <= 24 * 60) end += 12 * 60
  if (end <= start || start < 0 || end > 24 * 60) return null
  return { start: hhmm(start), end: hhmm(end) }
}

type Hour = { hour: number; min: number; ampm: 'am' | 'pm' | null; minutes: number }

function parseHour(s: string): Hour | null {
  HOUR.lastIndex = 0
  const m = HOUR.exec(s)
  if (!m || m[0].length !== s.length) return null
  const hour = parseInt(m[1], 10), min = m[2] ? parseInt(m[2], 10) : 0
  if (hour > 24 || min > 59) return null
  const ampm = m[3] ? (m[3].startsWith('a') ? 'am' : 'pm') : null
  let h = hour
  if (ampm === 'pm' && hour < 12) h = hour + 12
  if (ampm === 'am' && hour === 12) h = 0
  return { hour, min, ampm, minutes: h * 60 + min }
}

/** No am/pm given: 1–7 is afternoon, 8–12 is morning (12 = noon). 13–24 are taken literally. */
function guessAmPm(hour: number, min: number, isEnd: boolean): number {
  let h = hour
  if (hour >= 1 && hour <= 7) h = hour + 12
  void isEnd
  return h * 60 + min
}

function hhmm(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}
