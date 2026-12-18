import { describe, expect, it } from 'vitest'
import { cardNote } from './reservation-card'
import { longDateEs } from './hotel-stay-estimate'

describe('reservation card', () => {
  const config = { note: 'Lunes y martes el restaurante está cerrado.', note_weekdays: ['mon', 'tue'] }

  it('shows the weekday note only when a night falls on one of its days', () => {
    expect(cardNote(config, ['sun', 'mon'])).toBe(config.note)
    expect(cardNote(config, ['fri', 'sat'])).toBeNull()
    expect(cardNote({ note: 'Siempre' }, ['fri'])).toBe('Siempre')
    expect(cardNote({}, ['mon'])).toBeNull()
  })

  it('writes the long Spanish date', () => {
    expect(longDateEs('2026-12-14')).toBe('Lunes 14 de diciembre de 2026')
  })
})
