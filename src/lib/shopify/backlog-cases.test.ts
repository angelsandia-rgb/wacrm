import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const h = vi.hoisted(() => ({ dispatch: vi.fn(), resolve: vi.fn(), enqueue: vi.fn() }))
vi.mock('@/lib/observability/alerts', () => ({ dispatchSystemAlert: h.dispatch, resolveSystemAlert: h.resolve }))
vi.mock('./notification-jobs', () => ({ enqueueOrderNotification: h.enqueue }))

import { runShopifyBacklogCheck } from './backlog'

/** Every chained query resolves to the table's rows. */
function fakeDb(rows: Record<string, unknown[]>): SupabaseClient {
  return {
    from(table: string) {
      const chain: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'lt', 'gt', 'in', 'like', 'update']) chain[m] = () => chain
      chain.then = (f: (v: unknown) => unknown) => Promise.resolve({ data: rows[table] ?? [], error: null }).then(f)
      return chain
    },
  } as unknown as SupabaseClient
}

describe('runShopifyBacklogCheck — SAC cases (Casa Ceiba 2026-12)', () => {
  it('escalates an old case once to its people and raises no platform alert', async () => {
    const now = new Date('2026-12-20T12:00:00Z')
    await runShopifyBacklogCheck(fakeDb({
      shopify_config: [{ account_id: 'a' }],
      profiles: [{ user_id: 'owner' }],
      tasks: [{ id: 't1', account_id: 'a', created_at: '2026-11-21T15:47:00Z', title: 'Atender chat: Hola', assigned_to: 'agent' }],
    }), now)
    expect(h.enqueue).toHaveBeenCalledWith(expect.anything(), 'a', 'case:t1:escalated', expect.objectContaining({
      staff: expect.objectContaining({ userIds: ['owner', 'agent'] }),
    }))
    expect(h.dispatch).not.toHaveBeenCalled()
    expect(h.resolve).toHaveBeenCalledWith('shopify_backlog:a')
  })
})
