import { describe, expect, it } from 'vitest'
import { breakInlineBullets, dropSlashTitle } from './auto-reply'

describe('breakInlineBullets', () => {
  it('puts an inline list on its own lines (VSR 2026-12-20)', () => {
    const real =
      'Como referencia por noche: • 1 persona: Suite Clásica Q400 • 2 personas: Suite Clásica Q800 La disponibilidad la confirma Central.'
    expect(breakInlineBullets(real)).toBe(
      'Como referencia por noche:\n\n• 1 persona: Suite Clásica Q400\n• 2 personas: Suite Clásica Q800 La disponibilidad la confirma Central.',
    )
  })

  it('leaves an already structured list alone', () => {
    const ok = 'Compártame por favor:\n• Nombre completo\n• Teléfono\n\nY le envío los datos.'
    expect(breakInlineBullets(ok)).toBe(ok)
  })

  it('leaves a single bullet or plain text alone', () => {
    expect(breakInlineBullets('Con gusto • ya le confirmo.')).toBe('Con gusto • ya le confirmo.')
    expect(breakInlineBullets('¡Con mucho gusto!')).toBe('¡Con mucho gusto!')
  })
})

describe('dropSlashTitle', () => {
  it('removes the combined "Sr./Sra." title', () => {
    expect(dropSlashTitle('Con gusto, Sr./Sra. Pérez, le comparto las fotos.')).toBe('Con gusto, Pérez, le comparto las fotos.')
    expect(dropSlashTitle('Gracias, Sr./Sra.!')).toBe('Gracias!')
  })
  it('keeps a real single title', () => {
    expect(dropSlashTitle('Con gusto, Sr. Pérez.')).toBe('Con gusto, Sr. Pérez.')
    expect(dropSlashTitle('Gracias, Sra. López.')).toBe('Gracias, Sra. López.')
  })
})
