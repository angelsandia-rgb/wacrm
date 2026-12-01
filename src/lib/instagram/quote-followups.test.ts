import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
vi.mock('./send-message', () => ({ sendInstagramMessageToConversation: vi.fn() }))
import { sendInstagramMessageToConversation } from './send-message'
import { runInstagramQuoteFollowups, scheduleInstagramQuoteFollowup } from './quote-followups'

const now = new Date('2026-11-29T12:00:00Z')
const quotedAt = '2026-11-27T12:00:00Z'
type Row = Record<string, unknown>
function fixture() {
  const tables: Record<string, Row[]> = {
    conversations: [{ id: 'c', account_id: 'a', contact_id: 'ct', channel: 'instagram', status: 'open' }],
    quotes: [{ id: 'q', account_id: 'a', contact_id: 'ct', status: 'sent' }],
    quote_items: [{ account_id: 'a', quote_id: 'q', description: 'Sofá Aurora', position: 0 }],
    messages: [{ id: 'm', conversation_id: 'c', created_at: quotedAt, sender_type: 'bot', status: 'sent' },
      { id: 'in', conversation_id: 'c', created_at: '2026-11-27T11:00:00Z', sender_type: 'customer', instagram_window_evidence: { provider: 'meta', timestamp: '2026-11-27T11:00:00Z', ad_id: 'ad' } }],
    deals: [], shopify_order_requests: [], instagram_quote_followups: [],
  }
  const db = { from(table: string) {
    const filters: ((r: Row) => boolean)[] = []
    let patch: Row | undefined, insert: Row | undefined, upsert = false, single = false
    const chain = {
      select: () => chain, order: () => chain, limit: () => chain,
      eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return chain },
      neq: (k: string, v: unknown) => { filters.push(r => r[k] !== v); return chain },
      gte: (k: string, v: string) => { filters.push(r => String(r[k]) >= v); return chain },
      lte: (k: string, v: string) => { filters.push(r => String(r[k]) <= v); return chain },
      lt: (k: string, v: string) => { filters.push(r => String(r[k]) < v); return chain },
      gt: (k: string, v: string) => { filters.push(r => String(r[k]) > v); return chain },
      in: (k: string, v: unknown[]) => { filters.push(r => v.includes(r[k])); return chain },
      not: (k: string) => { filters.push(r => r[k] != null); return chain },
      update: (v: Row) => { patch = v; return chain },
      insert: (v: Row) => { insert = v; return chain },
      upsert: (v: Row) => { insert = v; upsert = true; return chain },
      single: () => { single = true; return chain },
      maybeSingle: () => { single = true; return chain },
      then(resolve: (v: unknown) => unknown) {
        if (insert && (!upsert || !tables[table].some(r => r.quote_id === insert!.quote_id))) tables[table].push({ id: 'job', status: 'scheduled', ...insert })
        const rows = tables[table].filter(r => filters.every(f => f(r)))
        if (patch) rows.forEach(r => Object.assign(r, patch))
        return Promise.resolve(resolve({ data: single ? rows[0] ?? null : rows, error: null }))
      },
    }
    return chain
  } } as unknown as SupabaseClient
  return { db, tables }
}
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(now)
  vi.stubEnv('ESTILO_INSTAGRAM_FOLLOWUP_ACCOUNT_ID', 'a')
  vi.stubEnv('ESTILO_INSTAGRAM_VERIFIED_AD_WINDOW_HOURS', '168')
  vi.mocked(sendInstagramMessageToConversation).mockReset().mockImplementation(async (_db, _account, _params, guard) => {
    await guard?.(); return { messageId: 'sent', whatsappMessageId: 'meta-sent' }
  })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

describe('quote followup orchestration', () => {
  it('is disabled by default without database access', async () => {
    vi.stubEnv('ESTILO_INSTAGRAM_FOLLOWUP_ACCOUNT_ID', '')
    expect(await runInstagramQuoteFollowups({} as SupabaseClient)).toEqual({ sent: 0, stopped: 0 })
  })
  it('schedules exactly 48h after delivery and deduplicates quote callbacks', async () => {
    const { db, tables } = fixture()
    await scheduleInstagramQuoteFollowup(db, 'a', 'c', 'q', 'm')
    await scheduleInstagramQuoteFollowup(db, 'a', 'c', 'q', 'm')
    expect(tables.instagram_quote_followups).toHaveLength(1)
    expect(tables.instagram_quote_followups[0].due_at).toBe(now.toISOString())
  })
  it('sends once under overlapping workers, as bot and without a human tag', async () => {
    const { db, tables } = fixture()
    await scheduleInstagramQuoteFollowup(db, 'a', 'c', 'q', 'm')
    await Promise.all([runInstagramQuoteFollowups(db), runInstagramQuoteFollowups(db)])
    expect(sendInstagramMessageToConversation).toHaveBeenCalledTimes(1)
    expect(vi.mocked(sendInstagramMessageToConversation).mock.calls[0][2]).toMatchObject({ senderType: 'bot', humanAgentTag: false, messageType: 'text' })
    expect(tables.instagram_quote_followups[0].status).toBe('sent')
  })
  it.each(['customer', 'agent', 'assigned', 'handoff', 'paused', 'accepted', 'won', 'cancelled', 'expired_window', 'unverified_ad'])('stops for %s', async scenario => {
    const { db, tables } = fixture()
    await scheduleInstagramQuoteFollowup(db, 'a', 'c', 'q', 'm')
    if (scenario === 'customer' || scenario === 'agent') tables.messages.push({ sender_type: scenario, conversation_id: 'c', created_at: '2026-11-28T12:00:00Z' })
    if (scenario === 'assigned') tables.conversations[0].assigned_agent_id = 'human'
    if (scenario === 'handoff') tables.conversations[0].ai_handoff_at = quotedAt
    if (scenario === 'paused') tables.conversations[0].ai_autoreply_disabled = true
    if (scenario === 'accepted') tables.quotes[0].status = 'accepted'
    if (scenario === 'won') tables.deals.push({ account_id: 'a', contact_id: 'ct', status: 'won' })
    if (scenario === 'cancelled') tables.shopify_order_requests.push({ account_id: 'a', conversation_id: 'c', status: 'cancelled' })
    if (scenario === 'expired_window') tables.messages[1].instagram_window_evidence = { provider: 'meta', timestamp: '2026-11-20T00:00:00Z', ad_id: 'ad' }
    if (scenario === 'unverified_ad') vi.stubEnv('ESTILO_INSTAGRAM_VERIFIED_AD_WINDOW_HOURS', '')
    await runInstagramQuoteFollowups(db)
    expect(sendInstagramMessageToConversation).not.toHaveBeenCalled()
    expect(['cancelled', 'blocked']).toContain(tables.instagram_quote_followups[0].status)
  })
  it('does not retry ambiguous send failures', async () => {
    const { db, tables } = fixture()
    await scheduleInstagramQuoteFollowup(db, 'a', 'c', 'q', 'm')
    vi.mocked(sendInstagramMessageToConversation).mockRejectedValue(new Error('timeout'))
    await runInstagramQuoteFollowups(db); await runInstagramQuoteFollowups(db)
    expect(sendInstagramMessageToConversation).toHaveBeenCalledTimes(1)
    expect(tables.instagram_quote_followups[0].status).toBe('uncertain')
  })

  it('cancels when the customer replies during provider target resolution', async () => {
    const { db, tables } = fixture()
    await scheduleInstagramQuoteFollowup(db, 'a', 'c', 'q', 'm')
    const provider = vi.fn()
    vi.mocked(sendInstagramMessageToConversation).mockImplementation(async (_db, _account, _params, guard) => {
      tables.messages.push({ conversation_id: 'c', sender_type: 'customer', created_at: now.toISOString() })
      await guard?.()
      provider()
      return { messageId: 'never', whatsappMessageId: 'never' }
    })
    await runInstagramQuoteFollowups(db)
    expect(provider).not.toHaveBeenCalled()
    expect(tables.instagram_quote_followups[0]).toMatchObject({ status: 'cancelled', reason: 'customer_replied' })
  })

  it('does not schedule for WhatsApp or a different account', async () => {
    const { db, tables } = fixture()
    await scheduleInstagramQuoteFollowup(db, 'different', 'c', 'q', 'm')
    tables.conversations[0].channel = 'whatsapp'
    await scheduleInstagramQuoteFollowup(db, 'a', 'c', 'q', 'm')
    expect(tables.instagram_quote_followups).toHaveLength(0)
  })
})
