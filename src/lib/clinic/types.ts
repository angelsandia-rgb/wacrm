// ============================================================
// Clinic vertical — the small enums and helpers the app validates
// against (migrations 122 + 123), kept together so the domain is one
// import.
// ============================================================

import type { AppointmentStatus, ConfirmationStatus } from './appointment-status'

export type { AppointmentStatus, ConfirmationStatus }

/** Where a patient originally came from (`patient_profiles.source`). */
export const PATIENT_SOURCES = [
  'WHATSAPP',
  'FACEBOOK',
  'INSTAGRAM',
  'WEB',
  'GOOGLE',
  'REFERRAL',
  'PHONE',
  'OTHER',
] as const
export type PatientSource = (typeof PATIENT_SOURCES)[number]

export function isPatientSource(v: unknown): v is PatientSource {
  return typeof v === 'string' && (PATIENT_SOURCES as readonly string[]).includes(v)
}

/** Recurrence for "repetir cita" (spec §8). Expansion happens app-side;
 *  every generated instance shares `recurrence_group_id`. */
export const RECURRENCE_FREQUENCIES = ['weekly', 'biweekly', 'monthly'] as const
export type RecurrenceFrequency = (typeof RECURRENCE_FREQUENCIES)[number]

export interface RecurrenceSpec {
  frequency: RecurrenceFrequency
  /** Total number of appointments including the first. 2..26. */
  count: number
}

export function isRecurrenceFrequency(v: unknown): v is RecurrenceFrequency {
  return typeof v === 'string' && (RECURRENCE_FREQUENCIES as readonly string[]).includes(v)
}
