import { describe, expect, it } from 'vitest'
import { extractWhatsAppAdReferral, extractZernioConversationAdReferral } from './webhook-referral'

describe('extractZernioConversationAdReferral', () => {
  it('reads Zernio stored ctwa_* metadata and adAttribution', () => {
    const r = extractZernioConversationAdReferral({
      id: 'conv_1',
      metadata: { ctwa_clid: 'clid123', ctwa_source_id: '120255', ctwa_headline: 'Drone 4K', ctwa_source_url: 'https://fb.me/x' },
      adAttribution: { adId: '120255', name: 'Drone video', campaignId: 'c1', campaignName: 'CC - WhatsApp - Drone', adSetId: 's1', adSetName: 'GT' },
    })
    expect(r).toMatchObject({
      source: 'ADS',
      channel: 'whatsapp',
      ad_id: '120255',
      ad_name: 'Drone video',
      campaign_id: 'c1',
      campaign_name: 'CC - WhatsApp - Drone',
      adset_id: 's1',
      adset_name: 'GT',
      headline: 'Drone 4K',
      source_url: 'https://fb.me/x',
      ctwa_clid: 'clid123',
    })
    expect(typeof r?.captured_at).toBe('string')
  })

  it('works with only the clid (Status placements may omit the ad id, or vice versa)', () => {
    expect(extractZernioConversationAdReferral({ metadata: { ctwa_clid: 'abc' } })).toMatchObject({ ctwa_clid: 'abc', source: 'ADS' })
    expect(extractZernioConversationAdReferral({ adAttribution: { adId: '9' } })).toMatchObject({ ad_id: '9' })
  })

  it('returns null for an organic conversation or junk', () => {
    expect(extractZernioConversationAdReferral({ id: 'c', metadata: {}, status: 'active' })).toBeNull()
    expect(extractZernioConversationAdReferral(undefined)).toBeNull()
    expect(extractZernioConversationAdReferral('x')).toBeNull()
    expect(extractZernioConversationAdReferral({ metadata: { ctwa_clid: '   ' } })).toBeNull()
  })
})

describe('extractWhatsAppAdReferral', () => {
  it('still reads message.metadata referral + ad', () => {
    expect(
      extractWhatsAppAdReferral({ referral: { ctwa_clid: 'k', source_id: '77', headline: 'H' }, ad: { name: 'A' } }),
    ).toMatchObject({ ad_id: '77', ctwa_clid: 'k', headline: 'H', ad_name: 'A' })
  })
  it('returns null without ad data', () => {
    expect(extractWhatsAppAdReferral({ interactive: {} })).toBeNull()
  })
})
