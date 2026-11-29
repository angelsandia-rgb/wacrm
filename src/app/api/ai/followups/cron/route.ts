import { runInstagramQuoteFollowups } from '@/lib/instagram/quote-followups'
import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { runFollowupSweep } from '@/lib/ai/followups-sweep'
import { runAbandonedCartSweep } from '@/lib/shopify/abandoned-carts'
import { runConfirmationReminderSweep } from '@/lib/shopify/confirmation-reminders'
import { runOrderNotificationSweep } from '@/lib/shopify/notification-jobs'
import { runShopifyBacklogCheck } from '@/lib/shopify/backlog'
import { runShopifyReconciliation } from '@/lib/shopify/reconcile'
import { runCardCheckoutReconciliation } from '@/lib/shopify/card-payments'
import { runNoticeEscalation } from '@/lib/shopify/escalation'
import { recordHeartbeat } from '@/lib/observability/heartbeat'
import { describeError } from '@/lib/observability/describe-error'

/**
 * Send due follow-up nudges for accounts that opted in
 * (`ai_configs.followups_enabled`). Meant to be hit on a schedule
 * (pg_cron — see migration 100) with the `x-cron-secret` header
 * matching `FOLLOWUPS_CRON_SECRET`, or `AUTOMATION_CRON_SECRET` as a
 * fallback so operators can reuse the secret the automations/flows
 * jobs already use.
 *
 * The per-step idempotency lives in `ai_followup_log` (one row per
 * attempt, unique on conversation + streak + step index), so an
 * accidental double invocation can't double-send.
 */
export async function GET(request: Request) {
  const expected =
    process.env.FOLLOWUPS_CRON_SECRET ?? process.env.AUTOMATION_CRON_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  const supplied = request.headers.get('x-cron-secret') ?? ''
  const suppliedBuf = Buffer.from(supplied)
  const expectedBuf = Buffer.from(expected)
  if (
    suppliedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(suppliedBuf, expectedBuf)
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const instagramQuotes = await runInstagramQuoteFollowups(supabaseAdmin())
    const result = await runFollowupSweep(supabaseAdmin())
    // Abandoned Shopify carts ride the same schedule; never fails the follow-ups run.
    const carts = await runAbandonedCartSweep(supabaseAdmin()).catch((err) => {
      console.error('[followups/cron] abandoned carts failed:', describeError(err))
      return null
    })
    const confirmations = await runConfirmationReminderSweep(supabaseAdmin()).catch((err) => {
      console.error('[followups/cron] confirmation reminders failed:', describeError(err))
      return null
    })
    // Before the sweep, so an expiry notice goes out in this same tick.
    const backlog = await runShopifyBacklogCheck(supabaseAdmin()).catch((err) => {
      console.error('[followups/cron] shopify backlog check failed:', describeError(err))
      return null
    })
    const orderNotifications = await runOrderNotificationSweep(supabaseAdmin())
    // Once an hour (the cron ticks every ~5 min): reads Shopify, so not every tick.
    const reconcile = new Date().getUTCMinutes() < 5
      ? await runShopifyReconciliation(supabaseAdmin()).catch((err) => {
        console.error('[followups/cron] shopify reconciliation failed:', describeError(err))
        return null
      })
      : null
    // Card links read back from Recurrente: a paid link whose webhook never
    // arrived is still completed or held. Each link is rechecked ~30 min apart.
    const cards = await runCardCheckoutReconciliation(supabaseAdmin()).catch((err) => {
      console.error('[followups/cron] card checkout reconciliation failed:', describeError(err))
      return null
    })
    // Store exception notices nobody read in 30 min also go out by email.
    const escalation = await runNoticeEscalation(supabaseAdmin()).catch((err) => {
      console.error('[followups/cron] notice escalation failed:', describeError(err))
      return null
    })
    await recordHeartbeat('followups_cron', {
      detail: `sent ${result.sent}, failed ${result.failed}, scanned ${result.scanned}` +
        (carts ? `; carts sent ${carts.sent}, pending ${carts.pending}, failed ${carts.failed}` : '') +
        (confirmations ? `; confirmations reminded ${confirmations.reminded}, escalated ${confirmations.escalated}` : '') +
        `; order notifications sent ${orderNotifications.sent}, pending ${orderNotifications.pending}` +
        (backlog ? `; requests expired ${backlog.expired}, stuck accounts ${backlog.stuckAccounts}` : '') +
        (reconcile ? `; reconciled ${reconcile.accounts}, flagged ${reconcile.flagged}` : '') +
        (cards ? `; card links checked ${cards.checked}, completed ${cards.completed}, held ${cards.held}, failed ${cards.failed}` : '') +
        (escalation ? `; notices emailed ${escalation.emailed}, failed ${escalation.failed}` : ''),
    })
    return NextResponse.json({ ...result, instagramQuotes, carts, confirmations, orderNotifications, backlog, reconcile, cards, escalation })
  } catch (err) {
    const message = describeError(err)
    console.error('[followups/cron] sweep failed:', message)
    await recordHeartbeat('followups_cron', { status: 'error', detail: message })
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
