import type { SupabaseClient } from '@supabase/supabase-js'
import type { CurrencyTotal } from '@/lib/currency'
import { hourInTimeZone } from '@/lib/ai/followups'
import { fetchAllRows } from '@/lib/supabase/fetch-all'

/** "What Sandía did for you in the last 7 days" — the panel's value card. */
export interface WeeklyValue {
  chatsAttended: number
  /** …of those, chats the AI answered at night (8 pm–8 am, account time). */
  nightChats: number
  paymentsReported: number
  salesConfirmed: number
  salesValue: CurrencyTotal[]
}

interface AiMessage { id: string; conversation_id: string; created_at: string }
interface DealRow { id: string; value: number | null; currency: string | null; won_at: string | null; payment_reported_at: string | null }

export function computeWeeklyValue(aiMessages: AiMessage[], deals: DealRow[], since: Date, timeZone: string): WeeklyValue {
  const chats = new Set<string>()
  const night = new Set<string>()
  for (const m of aiMessages) {
    chats.add(m.conversation_id)
    const h = hourInTimeZone(new Date(m.created_at), timeZone)
    if (h < 8 || h >= 20) night.add(m.conversation_id)
  }
  const totals = new Map<string, number>()
  let paymentsReported = 0
  let salesConfirmed = 0
  for (const d of deals) {
    if (d.payment_reported_at && new Date(d.payment_reported_at) >= since) paymentsReported++
    if (d.won_at && new Date(d.won_at) >= since) {
      salesConfirmed++
      const code = d.currency || 'GTQ'
      totals.set(code, (totals.get(code) ?? 0) + Number(d.value ?? 0))
    }
  }
  return {
    chatsAttended: chats.size,
    nightChats: night.size,
    paymentsReported,
    salesConfirmed,
    salesValue: [...totals].map(([currency, value]) => ({ currency, value })),
  }
}

export async function loadWeeklyValue(db: SupabaseClient, accountId: string, timeZone: string): Promise<WeeklyValue> {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
  const iso = since.toISOString()
  const [aiMessages, deals] = await Promise.all([
    // RLS scopes messages to the member's account (no account_id column).
    fetchAllRows<AiMessage>(
      () => db.from('messages').select('id, conversation_id, created_at').eq('ai_generated', true).gte('created_at', iso),
      { label: 'weekly ai messages' },
    ),
    fetchAllRows<DealRow>(
      () =>
        db
          .from('deals')
          .select('id, value, currency, won_at, payment_reported_at')
          .eq('account_id', accountId)
          .or(`won_at.gte.${iso},payment_reported_at.gte.${iso}`),
      { label: 'weekly deals' },
    ),
  ])
  return computeWeeklyValue(aiMessages, deals, since, timeZone)
}
