import { describe, expect, it } from 'vitest'
import { instagramWindowEvidence, julissaFollowup, permittedInstagramWindow, QUOTE_FOLLOWUP_DELAY, quoteFollowupDecision, type FollowupState } from './quote-followup-policy'

const now = Date.parse('2026-11-29T12:00:00Z')
const state: FollowupState = { quotedAt: new Date(now - QUOTE_FOLLOWUP_DELAY).toISOString(), conversationOpen: true, humanHandling: false, customerReplied: false, quoteOpen: true, orderClosed: false, windowAllowed: true }
describe('Instagram quote followup eligibility', () => {
  it('waits the full 48 hours from delivery', () => {
    expect(quoteFollowupDecision(state, now - 1)).toBe('not_due')
    expect(quoteFollowupDecision(state, now)).toBeNull()
  })
  it.each([
    [{ customerReplied: true }, 'customer_replied'],
    [{ humanHandling: true }, 'human_handling'],
    [{ quoteOpen: false }, 'sale_closed_or_cancelled'],
    [{ orderClosed: true }, 'sale_closed_or_cancelled'],
    [{ conversationOpen: false }, 'conversation_closed'],
    [{ windowAllowed: false }, 'meta_window_unverified_or_expired'],
  ] as const)('blocks unsafe state %j', (override, reason) => {
    expect(quoteFollowupDecision({ ...state, ...override }, now)).toBe(reason)
  })
  it('uses the provider timestamp and requires CTD evidence', () => {
    expect(instagramWindowEvidence(undefined, { source: 'ADS' }, now)).toBeNull()
    expect(instagramWindowEvidence(now + 1, null, now)).toBeNull()
    expect(instagramWindowEvidence(now, { source: 'ADS', ad_id: 'a' }, now)?.ad_id).toBeNull()
    expect(instagramWindowEvidence(now, { source: 'ADS', type: 'OPEN_THREAD', ad_id: 'a' }, now)?.ad_id).toBe('a')
  })
  it('expires the ordinary window at 24 hours', () => {
    const e = instagramWindowEvidence(now - 24 * 3_600_000, null, now)!
    expect(permittedInstagramWindow([e], now - 1, 0)).toBe(true)
    expect(permittedInstagramWindow([e], now, 168)).toBe(false)
    expect(permittedInstagramWindow([], now, 168)).toBe(false)
  })
  it('allows evidenced ads only with confirmed account duration and before expiry', () => {
    const e = instagramWindowEvidence(now - 49 * 3_600_000, { source: 'ADS', type: 'OPEN_THREAD', ad_id: 'a' }, now)!
    expect(permittedInstagramWindow([e], now, 168)).toBe(true)
    for (const hours of [0, 24, 48, 169, NaN]) expect(permittedInstagramWindow([e], now, hours)).toBe(false)
    expect(permittedInstagramWindow([e], Date.parse(e.timestamp) + 168 * 3_600_000, 168)).toBe(false)
  })
  it('never renews an ad window from repeated referral data', () => {
    const first = instagramWindowEvidence(now - 8 * 24 * 3_600_000, { source: 'ADS', type: 'OPEN_THREAD', ad_id: 'a' }, now)!
    const repeated = { ...first, timestamp: new Date(now - 48 * 3_600_000).toISOString() }
    expect(permittedInstagramWindow([repeated, first], now, 168)).toBe(false)
  })
  it('retakes quoted product with exactly one emoji per paragraph', () => {
    const text = julissaFollowup('Sofá Aurora 🛋️')
    expect(text).toContain('Sofá Aurora')
    expect(text).toContain('Julissa')
    expect(text).not.toMatch(/Q\d|mañana|disponible/)
    for (const p of text.split('\n\n')) expect(p.match(/\p{Extended_Pictographic}/gu)).toHaveLength(1)
    expect(() => julissaFollowup('')).toThrow()
  })
})
