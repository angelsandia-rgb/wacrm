import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mirrors src/app/api/whatsapp/webhook/route.test.ts's shared-hoisted-state
// pattern.
const h = vi.hoisted(() => ({
  runAutomationsForTrigger: vi.fn(),
  dispatchInboundToFlows: vi.fn(),
  dispatchInboundToAiReply: vi.fn(),
  dispatchWebhookEvent: vi.fn(),
  findExistingInstagramContact: vi.fn(),
  state: {
    messageUpsertResult: [{ id: 'msg-1' }] as { id: string }[],
    messageUpsertErrors: [] as { code: string; message: string }[],
    priorCustomerMsgCount: 0,
    replyContextParent: null as { id: string } | null,
    conversation: { id: 'conv-1', status: 'open', account_id: 'acc-1' },
    upsertCalls: [] as { row: Record<string, unknown>; options: unknown }[],
    rpcCalls: [] as { name: string; args: Record<string, unknown> }[],
    readReceiptUpdates: [] as string[],
    readReceiptScopes: [] as string[],
    conversationUpdates: [] as Record<string, unknown>[],
    afterCallbacks: [] as (() => Promise<void> | void)[],
  },
}))

vi.mock('next/server', () => ({
  after: (cb: () => Promise<void> | void) => {
    h.state.afterCallbacks.push(cb)
  },
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({ body, init }),
  },
}))

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from(table: string) {
      switch (table) {
        case 'instagram_config':
          // Routing lookup: select('*').eq('ig_account_id', ...) — bare
          // awaited array result, mirrors the WhatsApp route's
          // whatsapp_config lookup by phone_number_id.
          return {
            select: () => ({
              eq: () =>
                Promise.resolve({
                  data: [
                    {
                      account_id: 'acc-1',
                      user_id: 'user-1',
                      ig_account_id: 'ig-acct-1',
                      access_token: 'enc',
                    },
                  ],
                  error: null,
                }),
            }),
          }
        case 'conversations':
          // findOrCreateConversation: select().eq().eq().order().limit()
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  order: () => ({
                    limit: () =>
                      Promise.resolve({ data: [h.state.conversation], error: null }),
                  }),
                }),
              }),
            }),
            // persistOutboundEchoMessage's last-message bump for an
            // outbound-echo send — plain update, no RPC involved.
            update: (row: Record<string, unknown>) => {
              h.state.conversationUpdates.push(row)
              return { eq: () => Promise.resolve({ error: null }) }
            },
          }
        case 'messages':
          return {
            select: (_columns: string, options?: { head?: boolean }) =>
              options?.head
                ? {
                    eq: () => ({
                      eq: () =>
                        Promise.resolve({ count: h.state.priorCustomerMsgCount, error: null }),
                    }),
                  }
                : {
                    eq: (_col: string, value: string) => ({
                      eq: (scopeCol: string, scopeValue: string) => ({
                        // reply-context parent lookup
                        maybeSingle: () =>
                          Promise.resolve({ data: h.state.replyContextParent, error: null }),
                        // read-receipt lookup: account-scoped via the conversation join
                        then: (resolve: (v: unknown) => void) => {
                          if (scopeCol === 'conversations.account_id') {
                            h.state.readReceiptScopes.push(scopeValue)
                          }
                          resolve({ data: [{ id: `row:${value}` }], error: null })
                        },
                      }),
                    }),
                  },
            upsert: (row: Record<string, unknown>, options: unknown) => {
              h.state.upsertCalls.push({ row, options })
              return {
                select: () => {
                  const error = h.state.messageUpsertErrors.shift() ?? null
                  return Promise.resolve({ data: error ? null : h.state.messageUpsertResult, error })
                },
              }
            },
            update: (row: Record<string, unknown>) => {
              if (row.status === 'read') {
                return {
                  in: (_col: string, ids: string[]) => {
                    h.state.readReceiptUpdates.push(...ids.map((id) => id.replace(/^row:/, '')))
                    return Promise.resolve({ error: null })
                  },
                }
              }
              return { eq: () => Promise.resolve({ error: null }) }
            },
          }
        default:
          throw new Error(`unexpected table: ${table}`)
      }
    },
    rpc: (name: string, args: Record<string, unknown>) => {
      h.state.rpcCalls.push({ name, args })
      return Promise.resolve({ data: null, error: null })
    },
  }),
}))

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: () => 'plain-token',
}))
vi.mock('@/lib/instagram/api', () => ({
  getIgUserProfile: vi.fn(async () => null),
}))
vi.mock('@/lib/contacts/dedupe', () => ({
  findExistingInstagramContact: h.findExistingInstagramContact,
  // Unused by this suite (Instagram-only), but the shared dm-inbound
  // module imports it unconditionally — must be present or the mock
  // factory throws at import time.
  findExistingFacebookContact: vi.fn(),
  isUniqueViolation: () => false,
}))
vi.mock('@/lib/conversations/reopen', () => ({
  reopenClosedConversation: vi.fn(async () => false),
}))
vi.mock('@/lib/whatsapp/webhook-signature', () => ({
  verifyMetaWebhookSignature: () => true,
}))
vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: h.runAutomationsForTrigger,
}))
vi.mock('@/lib/flows/engine', () => ({
  dispatchInboundToFlows: h.dispatchInboundToFlows,
}))
vi.mock('@/lib/ai/auto-reply', () => ({
  dispatchInboundToAiReply: h.dispatchInboundToAiReply,
}))
vi.mock('@/lib/webhooks/deliver', () => ({
  dispatchWebhookEvent: h.dispatchWebhookEvent,
}))

import { POST } from './route'

const TEXT_MESSAGE = {
  sender: { id: 'igsid-1' },
  recipient: { id: 'ig-acct-1' },
  timestamp: 1700000000,
  message: { mid: 'ig-mid.1', text: 'hello' },
}

function inboundRequest(event: Record<string, unknown> = TEXT_MESSAGE) {
  const body = { entry: [{ id: 'ig-acct-1', messaging: [event] }] }
  return {
    text: async () => JSON.stringify(body),
    headers: { get: () => 'sha256=stub' },
  } as unknown as Request
}

async function runWebhook(event?: Record<string, unknown>) {
  const res = await POST(inboundRequest(event))
  for (const cb of h.state.afterCallbacks) await cb()
  return res
}

beforeEach(() => {
  vi.clearAllMocks()
  h.state.messageUpsertResult = [{ id: 'msg-1' }]
  h.state.messageUpsertErrors = []
  h.state.priorCustomerMsgCount = 0
  h.state.replyContextParent = null
  h.state.conversation = { id: 'conv-1', status: 'open', account_id: 'acc-1' }
  h.state.upsertCalls = []
  h.state.rpcCalls = []
  h.state.readReceiptUpdates = []
  h.state.readReceiptScopes = []
  h.state.conversationUpdates = []
  h.state.afterCallbacks = []
  h.findExistingInstagramContact.mockResolvedValue({ id: 'contact-1', instagram_id: 'igsid-1' })
  h.dispatchInboundToFlows.mockResolvedValue({ consumed: false })
  h.dispatchInboundToAiReply.mockResolvedValue(undefined)
  h.dispatchWebhookEvent.mockResolvedValue(undefined)
  h.runAutomationsForTrigger.mockResolvedValue(undefined)
})

describe('Instagram inbound webhook: idempotent insert', () => {
  it.each(['PGRST204', '42703'])('preserves inbound delivery before migration 190 (%s)', async code => {
    h.state.messageUpsertErrors = [{ code, message: 'column instagram_window_evidence does not exist' }]
    await runWebhook()
    expect(h.state.upsertCalls).toHaveLength(2)
    expect(h.state.upsertCalls[0].row).toHaveProperty('instagram_window_evidence')
    expect(h.state.upsertCalls[1].row).not.toHaveProperty('instagram_window_evidence')
    expect(h.state.upsertCalls[1].options).toMatchObject({ ignoreDuplicates: true })
    expect(h.dispatchInboundToAiReply).toHaveBeenCalledTimes(1)
  })

  it('does not retry unrelated database failures without evidence', async () => {
    h.state.messageUpsertErrors = [{ code: '42501', message: 'permission denied' }]
    await runWebhook()
    expect(h.state.upsertCalls).toHaveLength(1)
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
  })

  it('persists direct Meta message timestamp and CTD evidence for later window checks', async () => {
    const timestamp = Date.parse('2026-11-25T12:00:00Z')
    await runWebhook({ ...TEXT_MESSAGE, timestamp, message: {
      ...TEXT_MESSAGE.message, referral: { source: 'ADS', type: 'OPEN_THREAD', ad_id: 'ad-1' },
    } })
    expect(h.state.upsertCalls[0].row).toMatchObject({ instagram_window_evidence: {
      provider: 'meta', timestamp: '2026-11-25T12:00:00.000Z', ad_id: 'ad-1',
    } })
  })

  it('does not grant an ad window from a standalone referral attached to a later event', async () => {
    await runWebhook({ ...TEXT_MESSAGE, referral: { source: 'ADS', type: 'OPEN_THREAD', ad_id: 'ad-1' } })
    expect(h.state.upsertCalls[0].row).toMatchObject({ instagram_window_evidence: { ad_id: null } })
  })

  it('a genuine first delivery persists once and fans out downstream', async () => {
    await runWebhook()

    expect(h.state.upsertCalls).toHaveLength(1)
    expect(h.state.upsertCalls[0].options).toMatchObject({
      onConflict: 'conversation_id,message_id',
      ignoreDuplicates: true,
    })
    expect(h.state.upsertCalls[0].row).toMatchObject({
      sender_type: 'customer',
      content_type: 'text',
      content_text: 'hello',
      message_id: 'ig-mid.1',
    })
    expect(h.state.rpcCalls).toHaveLength(1)
    expect(h.dispatchInboundToFlows).toHaveBeenCalledTimes(1)
    expect(h.dispatchWebhookEvent).toHaveBeenCalledWith(
      expect.anything(),
      'acc-1',
      'message.received',
      expect.objectContaining({ channel: 'instagram' }),
    )
  })

  it('a replayed delivery is a no-op: no unread bump, no fan-out', async () => {
    h.state.messageUpsertResult = []

    await runWebhook()

    expect(h.state.upsertCalls).toHaveLength(1)
    expect(h.state.rpcCalls).toHaveLength(0)
    expect(h.dispatchInboundToFlows).not.toHaveBeenCalled()
    expect(h.runAutomationsForTrigger).not.toHaveBeenCalled()
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
    expect(h.dispatchWebhookEvent).not.toHaveBeenCalled()
  })
})

describe('Instagram inbound webhook: agent replies sent from outside wacrm (is_echo)', () => {
  // On a real echo event Meta swaps the usual roles: `sender` is OUR ig
  // account (we're the one who sent it) and `recipient` is the
  // customer — the opposite of a genuine inbound event's shape.
  const ECHO_EVENT = {
    sender: { id: 'ig-acct-1' },
    recipient: { id: 'igsid-1' },
    timestamp: 1700000000,
    message: { mid: 'ig-mid.echo', text: 'agent reply', is_echo: true },
  }

  it('records an agent reply sent from the native Instagram app instead of dropping it', async () => {
    await runWebhook(ECHO_EVENT)

    expect(h.state.upsertCalls).toHaveLength(1)
    expect(h.state.upsertCalls[0].row).toMatchObject({
      sender_type: 'agent',
      content_type: 'text',
      content_text: 'agent reply',
      message_id: 'ig-mid.echo',
      status: 'sent',
    })
    expect(h.state.conversationUpdates).toHaveLength(1)
    expect(h.state.conversationUpdates[0]).toMatchObject({ last_message_text: 'agent reply' })
  })

  it('never fires flows/automations/AI auto-reply for an echo — those react to the customer, not to our own agent', async () => {
    await runWebhook(ECHO_EVENT)

    expect(h.dispatchInboundToFlows).not.toHaveBeenCalled()
    expect(h.runAutomationsForTrigger).not.toHaveBeenCalled()
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
  })

  it('no-ops instead of duplicating when the echo mirrors a message wacrm itself already sent', async () => {
    // send-message.ts already inserted this exact (conversation_id,
    // message_id) row when it made the send — the echo arriving after
    // is the same idempotent-upsert-returns-nothing case as a genuine
    // retried customer message.
    h.state.messageUpsertResult = []

    await runWebhook(ECHO_EVENT)

    expect(h.state.upsertCalls).toHaveLength(1)
    expect(h.state.conversationUpdates).toHaveLength(0)
  })
})

describe('Instagram inbound webhook: quick-reply taps', () => {
  it('routes a quick_reply payload to flows as an interactive_reply and fires the automation trigger', async () => {
    await runWebhook({
      sender: { id: 'igsid-1' },
      recipient: { id: 'ig-acct-1' },
      timestamp: 1700000000,
      message: { mid: 'ig-mid.2', text: 'Yes please', quick_reply: { payload: 'YES' } },
    })

    expect(h.dispatchInboundToFlows).toHaveBeenCalledWith(
      expect.objectContaining({
        message: {
          kind: 'interactive_reply',
          reply_id: 'YES',
          reply_title: 'Yes please',
          meta_message_id: 'ig-mid.2',
        },
      }),
    )
    const triggers = h.runAutomationsForTrigger.mock.calls.map(
      (call) => (call[0] as { triggerType: string }).triggerType,
    )
    expect(triggers).toContain('interactive_reply')
    expect(h.dispatchInboundToAiReply).not.toHaveBeenCalled()
  })
})

describe('Instagram inbound webhook: media attachments', () => {
  it('stores the attachment CDN URL directly, no media-id fetch step', async () => {
    await runWebhook({
      sender: { id: 'igsid-1' },
      recipient: { id: 'ig-acct-1' },
      timestamp: 1700000000,
      message: {
        mid: 'ig-mid.3',
        attachments: [{ type: 'image', payload: { url: 'https://cdn.example/photo.jpg' } }],
      },
    })

    expect(h.state.upsertCalls[0].row).toMatchObject({
      content_type: 'image',
      media_url: 'https://cdn.example/photo.jpg',
    })
  })

  it("maps Instagram's 'file' attachment type to the 'document' content_type", async () => {
    await runWebhook({
      sender: { id: 'igsid-1' },
      recipient: { id: 'ig-acct-1' },
      timestamp: 1700000000,
      message: {
        mid: 'ig-mid.4',
        attachments: [{ type: 'file', payload: { url: 'https://cdn.example/invoice.pdf' } }],
      },
    })

    expect(h.state.upsertCalls[0].row).toMatchObject({ content_type: 'document' });
  })
})

describe('Instagram inbound webhook: read receipts', () => {
  it('mirrors event.read.mid onto messages.status without touching messages/conversations otherwise', async () => {
    await runWebhook({
      sender: { id: 'igsid-1' },
      recipient: { id: 'ig-acct-1' },
      timestamp: 1700000000,
      read: { mid: 'ig-mid.read-me' },
    })

    expect(h.state.readReceiptUpdates).toEqual(['ig-mid.read-me'])
    // Scoped to the receiving config's account, never a bare message_id match.
    expect(h.state.readReceiptScopes).toEqual(['acc-1'])
    expect(h.state.upsertCalls).toHaveLength(0)
    expect(h.dispatchInboundToFlows).not.toHaveBeenCalled()
  })
})
