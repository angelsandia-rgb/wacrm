import { describe, expect, it } from 'vitest'
import { computeWeeklyValue } from './weekly-value'

describe('computeWeeklyValue', () => {
  const since = new Date('2026-12-17T00:00:00Z')
  it('counts chats, night chats (account time), payments and sales', () => {
    const v = computeWeeklyValue(
      [
        { id: '1', conversation_id: 'a', created_at: '2026-12-20T16:00:00Z' }, // 10:00 GT
        { id: '2', conversation_id: 'a', created_at: '2026-12-20T17:00:00Z' },
        { id: '3', conversation_id: 'b', created_at: '2026-12-21T04:30:00Z' }, // 22:30 GT
      ],
      [
        { id: 'd1', value: 800, currency: 'GTQ', won_at: '2026-12-22T10:00:00Z', payment_reported_at: '2026-12-21T10:00:00Z' },
        { id: 'd2', value: 500, currency: 'GTQ', won_at: null, payment_reported_at: '2026-12-23T10:00:00Z' },
        { id: 'd3', value: 999, currency: 'GTQ', won_at: '2026-12-01T10:00:00Z', payment_reported_at: '2026-12-18T10:00:00Z' },
      ],
      since,
      'America/Guatemala',
    )
    expect(v).toEqual({
      chatsAttended: 2,
      nightChats: 1,
      paymentsReported: 3,
      salesConfirmed: 1,
      salesValue: [{ currency: 'GTQ', value: 800 }],
    })
  })
})
