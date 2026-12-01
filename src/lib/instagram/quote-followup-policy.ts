const HOUR = 3_600_000
export const QUOTE_FOLLOWUP_DELAY = 48 * HOUR

export interface WindowEvidence {
  provider: 'meta'
  timestamp: string
  ad_id: string | null
}

/** Only the signed, direct Meta message webhook supplies this evidence.
 * Receipt time, contact attribution, standalone referrals and echoes cannot open a window. */
export function instagramWindowEvidence(timestamp: unknown, referral: unknown, now = Date.now()): WindowEvidence | null {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0 || timestamp > now) return null
  const r = referral as { source?: unknown; type?: unknown; ad_id?: unknown } | null
  return {
    provider: 'meta', timestamp: new Date(timestamp).toISOString(),
    ad_id: r?.source === 'ADS' && r.type === 'OPEN_THREAD' && typeof r.ad_id === 'string' && r.ad_id.trim() ? r.ad_id : null,
  }
}

export function permittedInstagramWindow(evidence: WindowEvidence[], now: number, verifiedAdHours: number): boolean {
  const adStarts = new Map<string, number>()
  for (const e of evidence) {
    const at = Date.parse(e.timestamp)
    if (e.provider !== 'meta' || !Number.isFinite(at) || at > now) continue
    if (now < at + 24 * HOUR) return true
    // Repeated referrals for the same ad must never slide the first-message anchor.
    if (e.ad_id) adStarts.set(e.ad_id, Math.min(adStarts.get(e.ad_id) ?? Infinity, at))
  }
  if (!Number.isFinite(verifiedAdHours) || verifiedAdHours <= 24 || verifiedAdHours > 168) return false
  return [...adStarts.values()].some(at => now < at + verifiedAdHours * HOUR)
}

export interface FollowupState {
  quotedAt: string
  conversationOpen: boolean
  humanHandling: boolean
  customerReplied: boolean
  quoteOpen: boolean
  orderClosed: boolean
  windowAllowed: boolean
}

export function quoteFollowupDecision(s: FollowupState, now: number): string | null {
  if (!Number.isFinite(Date.parse(s.quotedAt))) return 'invalid_quote_timestamp'
  if (s.customerReplied) return 'customer_replied'
  if (!s.quoteOpen || s.orderClosed) return 'sale_closed_or_cancelled'
  if (!s.conversationOpen) return 'conversation_closed'
  if (s.humanHandling) return 'human_handling'
  if (now < Date.parse(s.quotedAt) + QUOTE_FOLLOWUP_DELAY) return 'not_due'
  if (!s.windowAllowed) return 'meta_window_unverified_or_expired'
  return null
}

export function julissaFollowup(product: string): string {
  // Snapshot descriptions only; no model inference, prices, availability or promised dates.
  const clean = product.replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u200D]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 500)
  if (!clean) throw new Error('missing_quoted_product')
  return `¡Hola! Le saluda Julissa, su asesora de Estilo y Confort. Quería saber qué le pareció la cotización de ${clean}. 😊\n\n¡Con gusto le ayudo a resolver sus dudas y dar el siguiente paso con su compra! ¿Qué necesita para decidirse? ✨`
}
