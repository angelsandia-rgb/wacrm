import type { SupabaseClient } from '@supabase/supabase-js'
import { sendInstagramMessageToConversation } from './send-message'
import { julissaFollowup, permittedInstagramWindow, QUOTE_FOLLOWUP_DELAY, quoteFollowupDecision, type WindowEvidence } from './quote-followup-policy'

export function enabledQuoteFollowupAccount(): string | null {
  return process.env.ESTILO_INSTAGRAM_FOLLOWUP_ACCOUNT_ID?.trim() || null
}

function checked<T>(result: { data: T; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message)
  return result.data
}

/** Called only after confirmed quote delivery. Unique quote key makes retries no-ops.
 * Does not infer a quote from AI prose or a pipeline stage. */
export async function scheduleInstagramQuoteFollowup(db: SupabaseClient, accountId: string, conversationId: string, quoteId: string, messageId: string): Promise<void> {
  if (enabledQuoteFollowupAccount() !== accountId) return
  const conversation = checked(await db.from('conversations').select('channel, contact_id').eq('account_id', accountId).eq('id', conversationId).single())
  if (!conversation) throw new Error('conversation_missing')
  if (conversation.channel !== 'instagram') return
  const quote = checked(await db.from('quotes').select('contact_id, status').eq('account_id', accountId).eq('id', quoteId).single())
  if (!quote) throw new Error('quote_missing')
  if (quote.contact_id !== conversation.contact_id || quote.status !== 'sent') throw new Error('quote_conversation_mismatch')
  const message = checked(await db.from('messages').select('created_at, status, sender_type').eq('conversation_id', conversationId).eq('id', messageId).single())
  if (!message) throw new Error('quote_message_missing')
  if (message.sender_type === 'customer' || !['sent', 'delivered', 'read'].includes(message.status)) throw new Error('quote_delivery_unconfirmed')
  const items = checked(await db.from('quote_items').select('description').eq('account_id', accountId).eq('quote_id', quoteId).order('position'))
  const product = (items ?? []).map(i => i.description).join(', ')
  julissaFollowup(product) // Fail closed when the quote has no usable product snapshot.
  checked(await db.from('instagram_quote_followups').upsert({
    account_id: accountId, conversation_id: conversationId, quote_id: quoteId,
    quote_message_id: messageId, quoted_at: message.created_at,
    due_at: new Date(Date.parse(message.created_at) + QUOTE_FOLLOWUP_DELAY).toISOString(),
    product_text: product,
  }, { onConflict: 'account_id,quote_id', ignoreDuplicates: true }))
  checked(await db.from('instagram_quote_followups').update({ status: 'cancelled', reason: 'newer_quote_sent', finished_at: new Date().toISOString() })
    .eq('account_id', accountId).eq('conversation_id', conversationId).eq('status', 'scheduled').neq('quote_id', quoteId).lt('quoted_at', message.created_at))
}

interface Job {
  id: string; account_id: string; conversation_id: string; quote_id: string
  quote_message_id: string; quoted_at: string; product_text: string
}

const cancellationReasons = new Set(['customer_replied', 'sale_closed_or_cancelled', 'conversation_closed', 'human_handling', 'newer_quote_sent'])
const reasonLabels: Record<string, string> = {
  customer_replied: 'el cliente respondió después de la cotización',
  sale_closed_or_cancelled: 'la cotización o el pedido ya se cerró o canceló',
  conversation_closed: 'la conversación está cerrada',
  human_handling: 'un asesor humano está atendiendo la conversación o la IA está pausada',
  newer_quote_sent: 'se envió una cotización más reciente',
  meta_window_unverified_or_expired: 'la ventana de Meta venció o no hay evidencia suficiente para autorizar el envío',
}

async function recordTeamNote(db: SupabaseClient, job: Job, reason: string): Promise<void> {
  checked(await db.from('messages').insert({ conversation_id: job.conversation_id, sender_type: 'bot', content_type: 'internal_note', status: 'sent',
    content_text: `Seguimiento de Julissa detenido: ${reasonLabels[reason] ?? reason}. Cotización: ${job.quote_id}. No reintentar sin revisar el estado del envío.` }))
}

async function decision(db: SupabaseClient, job: Job, now: number): Promise<string | null> {
  const c = checked(await db.from('conversations').select('channel, contact_id, status, assigned_agent_id, ai_handoff_at, ai_autoreply_disabled')
    .eq('account_id', job.account_id).eq('id', job.conversation_id).single())
  if (!c) return 'conversation_missing'
  if (c.channel !== 'instagram') return 'channel_changed'
  const quote = checked(await db.from('quotes').select('status, contact_id, deal_id').eq('account_id', job.account_id).eq('id', job.quote_id).single())
  if (!quote) return 'quote_missing'
  if (quote.contact_id !== c.contact_id) return 'quote_conversation_mismatch'
  const newer = checked(await db.from('instagram_quote_followups').select('id').eq('account_id', job.account_id)
    .eq('conversation_id', job.conversation_id).gt('quoted_at', job.quoted_at).limit(1))
  if (newer?.length) return 'newer_quote_sent'
  const replies = checked(await db.from('messages').select('sender_type').eq('conversation_id', job.conversation_id)
    .in('sender_type', ['customer', 'agent']).neq('content_type', 'internal_note').neq('id', job.quote_message_id).gte('created_at', job.quoted_at).limit(1000))
  const deals = checked(await db.from('deals').select('status, won_at').eq('account_id', job.account_id).eq('contact_id', c.contact_id))
  const orders = checked(await db.from('shopify_order_requests').select('status').eq('account_id', job.account_id).eq('conversation_id', job.conversation_id))
  // Fetch the full evidence history (bounded, fail closed on overflow) so a repeated
  // ad referral cannot manufacture a later starting date for the same ad.
  const rows = checked(await db.from('messages').select('instagram_window_evidence').eq('conversation_id', job.conversation_id)
    .eq('sender_type', 'customer').not('instagram_window_evidence', 'is', null).order('created_at').limit(1001))
  if ((rows?.length ?? 0) > 1000) return 'evidence_history_overflow'
  const evidence = (rows ?? []).map(r => r.instagram_window_evidence as WindowEvidence)
  return quoteFollowupDecision({
    quotedAt: job.quoted_at, conversationOpen: c.status === 'open',
    humanHandling: !!(c.assigned_agent_id || c.ai_handoff_at || c.ai_autoreply_disabled || replies?.some(r => r.sender_type === 'agent')),
    customerReplied: !!replies?.some(r => r.sender_type === 'customer'), quoteOpen: quote.status === 'sent',
    orderClosed: !!deals?.some(d => d.status !== 'open' || d.won_at) || !!orders?.some(o => o.status !== 'pending'),
    windowAllowed: permittedInstagramWindow(evidence, now, Number(process.env.ESTILO_INSTAGRAM_VERIFIED_AD_WINDOW_HOURS ?? 0)),
  }, now)
}

/** Atomic compare-and-set claim BEFORE any external send. A timeout/crash is never
 * retried automatically: Meta has no idempotency guarantee for this send endpoint. */
export async function runInstagramQuoteFollowups(db: SupabaseClient): Promise<{ sent: number; stopped: number }> {
  const accountId = enabledQuoteFollowupAccount()
  const result = { sent: 0, stopped: 0 }
  if (!accountId) return result
  const now = new Date().toISOString()
  checked(await db.from('instagram_quote_followups').update({ status: 'uncertain', reason: 'worker_interrupted_check_provider_before_retry', finished_at: now })
    .eq('account_id', accountId).eq('status', 'sending').lt('claimed_at', new Date(Date.now() - 15 * 60_000).toISOString()))
  const jobs = checked(await db.from('instagram_quote_followups').select('*').eq('account_id', accountId).eq('status', 'scheduled')
    .lte('due_at', now).order('due_at').limit(50)) as Job[]
  for (const job of jobs ?? []) {
    const claimed = checked(await db.from('instagram_quote_followups').update({ status: 'sending', claimed_at: new Date().toISOString() })
      .eq('account_id', accountId).eq('id', job.id).eq('status', 'scheduled').select('id').maybeSingle())
    if (!claimed) continue
    let attempted = false
    try {
      const reason = await decision(db, job, Date.now())
      if (reason) {
        const cancelled = cancellationReasons.has(reason)
        checked(await db.from('instagram_quote_followups').update({ status: cancelled ? 'cancelled' : 'blocked', reason, finished_at: new Date().toISOString() }).eq('id', job.id).eq('account_id', accountId))
        // Visible in the conversation, without contacting the customer.
        await recordTeamNote(db, job, reason)
        result.stopped++
        continue
      }
      if (enabledQuoteFollowupAccount() !== accountId) throw new Error('automation_disabled')
      const contentText = julissaFollowup(job.product_text)
      attempted = true
      const sent = await sendInstagramMessageToConversation(db, accountId, {
        conversationId: job.conversation_id, messageType: 'text', contentText, senderType: 'bot', humanAgentTag: false,
      }, async () => {
        // Database failures here also happen BEFORE the provider request.
        attempted = false
        const finalReason = await decision(db, job, Date.now())
        if (finalReason || enabledQuoteFollowupAccount() !== accountId) {
          attempted = false
          throw new Error(finalReason ?? 'automation_disabled')
        }
        attempted = true
      })
      checked(await db.from('instagram_quote_followups').update({ status: 'sent', sent_message_id: sent.messageId, finished_at: new Date().toISOString() }).eq('id', job.id).eq('account_id', accountId))
      result.sent++
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      checked(await db.from('instagram_quote_followups').update({ status: attempted ? 'uncertain' : cancellationReasons.has(reason) ? 'cancelled' : 'blocked', reason, finished_at: new Date().toISOString() }).eq('id', job.id).eq('account_id', accountId))
      await recordTeamNote(db, job, attempted ? `Resultado incierto del proveedor (${reason}); comprobar si el mensaje llegó antes de cualquier envío manual` : reason)
      console.error('[instagram quote followup]', job.id, reason)
      result.stopped++
    }
  }
  return result
}
