/** Hotel handoffs must not promise deadlines that reception has not agreed. */
import { hourInTimeZone } from './followups'

const NIGHT_LINE = 'Nuestro horario de atención es de 8:00 am a 8:00 pm.'
const PROMISE_RE = /(?:\s*,)?\s*\b(?:en breve|en un momento|muy pronto|en unos minutos|(?:en )?un m[aá]ximo de (?:una hora|1 hora|20 minutos)|en menos de una hora)\b/gi
const DEADLINE_SENTENCE_RE = /(?:Le dar[aá]n seguimiento|Le atender[aá]n|Le responder[aá]n)\s+(?:en )?un m[aá]ximo de (?:una|1) hora[.!]?\s*/gi

export function isAfterHours(now: Date, timeZone: string): boolean {
  const h = hourInTimeZone(now, timeZone)
  return h >= 20 || h < 8
}

/** When the current after-hours stretch began (8 pm local), or null in
 *  business hours. Staff go home at 8 pm: a reply they wrote before then
 *  must not keep the night AI quiet (VSR 2026-12-19: a guest waited 2 h 47 m). */
export function afterHoursStart(now: Date, timeZone: string): string | null {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now)
  const h = Number(parts.find((p) => p.type === 'hour')?.value)
  const m = Number(parts.find((p) => p.type === 'minute')?.value)
  if (h >= 8 && h < 20) return null
  const msSince = (((h - 20 + 24) % 24) * 60 + m) * 60_000 + now.getUTCSeconds() * 1000 + now.getUTCMilliseconds()
  return new Date(now.getTime() - msSince).toISOString()
}

export function withAttentionHours(text: string, afterHours: boolean, force = false): string {
  if (!text) return text
  const base = text.replace(DEADLINE_SENTENCE_RE, '').replace(PROMISE_RE, '')
    .replace(/\s+([.,;!?])/g, '$1').replace(/[ ]{2,}/g, ' ').trim()
  if (!afterHours || !force || /horario de atenci[oó]n/i.test(base)) return base
  const emoji = base.match(/\s*[\p{Extended_Pictographic}️]+$/u)?.[0] ?? ''
  return `${base.slice(0, base.length - emoji.length)} ${NIGHT_LINE}${emoji}`
}


/** The hotel owner has authorized these availability follow-up windows. */
export function availabilityConfirmationLine(afterHours: boolean, english = false): string {
  if (english) return afterHours
    ? 'Our Reservations Office will confirm which room is available during business hours, from 8:00 am to 8:00 pm.'
    : 'Our Reservations Office will confirm availability within a maximum of 2 hours.'
  return afterHours
    ? 'Central de Reservaciones le confirmar\u00e1 qu\u00e9 habitaci\u00f3n estar\u00eda disponible en horario h\u00e1bil, de 8:00 a. m. a 8:00 p. m.'
    : 'Central de Reservaciones le confirmar\u00e1 la disponibilidad en un m\u00e1ximo de 2 horas.'
}

/** Prompt note for hotel accounts, shared by the live bot and the Playground. */
export function hotelAvailabilityCommitment(timeZone: string, now = new Date()): string {
  return `HOTEL AVAILABILITY COMMITMENT: Give the full reception follow-up window once for a recent request: ${availabilityConfirmationLine(isAfterHours(now, timeZone))} Later estimates may simply say subject to availability. Do not repeat that the hotel confirms or repeat reception hours in consecutive replies. Combine the requested facts and estimate in one reply. Restate the window if the guest asks whether the booking is confirmed. Never promise availability or a confirmed booking.`
}

export function withAvailabilityConfirmationTiming(text: string, afterHours: boolean, english = false): string {
  const line = availabilityConfirmationLine(afterHours, english)
  if (text.includes(line)) return text
  let base = withAttentionHours(text, afterHours)
  if (afterHours) base = base.replace(/\s*(?:en (?:un m[aá]ximo de )?(?:2|dos) horas|within (?:a maximum of )?(?:2|two) hours)/gi, '')
    .replace(/\s+([.,;!?])/g, '$1').trim()
  return [base, line].filter(Boolean).join(' ')
}

function noticeParts(text: string): string[] {
  // Protect a. m./p. m. before splitting sentences.
  return text.replace(/\b([ap])\.\s*m\./gi, '$1\uE000m\uE000')
    .split(/(?<=[.!?])\s+|\n+/).map(s => s.replace(/\uE000/g, '.').trim()).filter(Boolean)
}

function isAvailabilityNotice(text: string): boolean {
  const s = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  return /^(?:(?:el )?hotel|recepcion|central de reservaciones|un companero|nuestro equipo|the hotel|reception|our reservations office)\b/.test(s)
    && /confirmara|confirmaria|confirmar|verificar|verify|confirm/.test(s)
    && /disponib|availab/.test(s) && !/\b(?:total|tarifa|precio|price|rate)\b/.test(s)
    && !/\b(?:q|gtq|usd)\s*\d|\$\s*\d/i.test(s)
}

export function hasAvailabilityTiming(text: string, afterHours: boolean): boolean {
  const s = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  return /disponib|availab/.test(s) && /confirm|verific/.test(s)
    && (afterHours ? /horario (?:habil|de atencion)|(?:reception|business) hours/.test(s) : /(?:2|dos|two) hours?|(?:2|dos) horas/.test(s))
}

/** One full window per recent request; later estimates retain a short caveat. */
export function conciseAvailabilityNotice(text: string, afterHours: boolean, english: boolean,
  options: { alreadyExplained: boolean; requireNotice: boolean }): string {
  const parts = noticeParts(withAttentionHours(text, afterHours))
  const notices = parts.filter(isAvailabilityNotice)
  if (!options.requireNotice && (!options.alreadyExplained || notices.length === 0)) return text
  const kept = parts.filter(s => !isAvailabilityNotice(s)).join(' ')
  if (!options.requireNotice) return kept
  if (!options.alreadyExplained) return [kept, availabilityConfirmationLine(afterHours, english)].filter(Boolean).join(' ')
  if (/sujet[oa]s? a disponibilidad|subject to (?:hotel )?availability/i.test(kept)) return kept
  const caveat = english ? 'Estimate subject to availability.' : 'Estimado sujeto a disponibilidad.'
  return [kept, caveat].filter(Boolean).join(' ')
}
