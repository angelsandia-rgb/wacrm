import type { SupabaseClient } from '@supabase/supabase-js'
import { sendMessageToConversation, SendMessageError } from '@/lib/whatsapp/send-message'
import { signCatalogConversation } from '@/lib/products/catalog-link-token'
import { loadShopifyConfig, shopifyGraphql } from '@/lib/shopify/api'

export class SendCatalogError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message)
  }
}

/**
 * `NEXT_PUBLIC_SITE_URL` verbatim, no trailing slash — this runs from
 * both an HTTP route (which has a `Request` to derive an origin from)
 * and the AI's autonomous auto-reply path (a background job with no
 * incoming request), so per .env.local.example's own guidance this is
 * exactly the case the env var exists for: reading it directly rather
 * than plumbing a `Request` through every caller.
 */
function siteBaseUrl(): string {
  const explicit = process.env.NEXT_PUBLIC_SITE_URL?.trim()
  if (!explicit) {
    throw new SendCatalogError('NEXT_PUBLIC_SITE_URL is not configured.', 500)
  }
  return explicit.replace(/\/+$/, '')
}

/**
 * The account's canonical public-catalog link for a conversation — the
 * short `/c/<slug>` alias when a slug is set, else `/catalog/<uuid>`,
 * always carrying the HMAC-signed conversation token so the catalog
 * page can hand the thread straight back on a quote request. Exported so
 * the auto-reply path can rewrite a stale catalog URL the model pasted
 * (a `/c/<slug>` the account has since renamed) to the live one instead
 * of sending the customer a dead link.
 */
export function catalogUrlForConversation(
  accountId: string,
  catalogSlug: string | null,
  conversationId: string,
): string {
  const path = catalogSlug ? `/c/${catalogSlug}` : `/catalog/${accountId}`
  return `${siteBaseUrl()}${path}?c=${signCatalogConversation(conversationId)}`
}

/** A store connected to Shopify sells from its own storefront (cart,
 *  checkout, stock), so that is "the catalog" the customer gets — its
 *  primary domain, or the myshopify one (it redirects there) if the
 *  lookup fails. Null when the account has no Shopify store. */
export async function shopifyStoreUrl(db: SupabaseClient, accountId: string): Promise<string | null> {
  let cfg
  try {
    cfg = await loadShopifyConfig(db, accountId)
  } catch {
    return null
  }
  if (!cfg) return null
  try {
    const data = await shopifyGraphql<{ shop: { primaryDomain: { url: string } } }>(cfg, '{ shop { primaryDomain { url } } }')
    return data.shop.primaryDomain.url.replace(/\/+$/, '')
  } catch {
    return `https://${cfg.shop}`
  }
}

interface CatalogDeliveryRow {
  catalog_delivery_mode: 'digital' | 'pdf' | 'photos' | 'off'
  catalog_pdf_url: string | null
  catalog_photo_urls: string[] | null
  catalog_slug: string | null
}

/**
 * Sends the account's catalog to `conversationId` — the shared core
 * behind both the human-triggered `POST /api/products/send-catalog`
 * route and the AI's autonomous `send_catalog` action
 * (`src/lib/ai/auto-reply.ts`). `sendMessageToConversation` is
 * channel-agnostic, so every mode below already works over WhatsApp,
 * Instagram, and Facebook without any per-channel branching here.
 *
 * Branches on `accounts.catalog_delivery_mode` (migration 068) — each
 * company adapts this to whatever already worked for them before Chat
 * Sandía, rather than being forced onto the live digital page:
 *
 *   - 'digital' (default): unchanged — a link to the always-current
 *     public catalog page.
 *   - 'pdf' / 'photos': the owner's own existing catalog file(s),
 *     uploaded as-is in Products → Catalog — never generated from
 *     product records. `products` stays the separate, always-
 *     searchable database the team/AI use for price/detail questions
 *     even when what's actually sent is just a PDF/photos.
 */
export async function sendCatalogToConversation(
  db: SupabaseClient,
  accountId: string,
  conversationId: string,
  /** 'bot' when the AI sends it on its own — keeps it apart from a
   *  teammate's message (see src/lib/ai/human-reply.ts). */
  senderType: 'agent' | 'bot' = 'agent',
): Promise<{ catalogUrl: string | null }> {
  const { data: account, error: accountError } = await db
    .from('accounts')
    .select('catalog_delivery_mode, catalog_pdf_url, catalog_photo_urls, catalog_slug')
    .eq('id', accountId)
    .maybeSingle<CatalogDeliveryRow>()
  if (accountError) throw new SendCatalogError(accountError.message, 500)
  const mode = account?.catalog_delivery_mode ?? 'digital'

  // VSR 2026-12-20: the owner never approved sharing the catalog page.
  if (mode === 'off') throw new SendCatalogError('Catalog sending is turned off for this account.', 409)

  if (mode === 'pdf') {
    const pdfUrl = account?.catalog_pdf_url
    if (!pdfUrl) {
      throw new SendCatalogError(
        'Catalog is set to PDF but none has been uploaded yet — upload one in Products → Catalog.',
      )
    }
    try {
      await sendMessageToConversation(db, accountId, {
        conversationId,
        messageType: 'document',
        mediaUrl: pdfUrl,
        filename: 'Catalogo.pdf',
        senderType,
      })
    } catch (err) {
      if (err instanceof SendMessageError) throw new SendCatalogError(err.message, err.status)
      throw err
    }
    return { catalogUrl: null }
  }

  if (mode === 'photos') {
    const photoUrls = account?.catalog_photo_urls ?? []
    if (photoUrls.length === 0) {
      throw new SendCatalogError(
        'Catalog is set to photos but none have been uploaded yet — upload them in Products → Catalog.',
      )
    }
    try {
      for (const photoUrl of photoUrls) {
        await sendMessageToConversation(db, accountId, {
          conversationId,
          messageType: 'image',
          mediaUrl: photoUrl,
          senderType,
        })
      }
    } catch (err) {
      if (err instanceof SendMessageError) throw new SendCatalogError(err.message, err.status)
      throw err
    }
    return { catalogUrl: null }
  }

  const store = await shopifyStoreUrl(db, accountId)
  if (store) {
    try {
      await sendMessageToConversation(db, accountId, {
        conversationId,
        messageType: 'text',
        contentText: `Aquí puede ver todos nuestros productos y hacer su pedido: ${store}`,
        senderType,
      })
    } catch (err) {
      if (err instanceof SendMessageError) throw new SendCatalogError(err.message, err.status)
      throw err
    }
    return { catalogUrl: store }
  }

  // 'digital' — unchanged behavior, requires at least one active
  // product (the other two modes don't depend on `products` for what
  // gets sent, so this check stays scoped to this branch).
  const { count, error: countError } = await db
    .from('products')
    .select('id', { count: 'exact', head: true })
    .eq('account_id', accountId)
    .eq('is_active', true)
  if (countError) throw new SendCatalogError(countError.message, 500)
  if (!count) {
    throw new SendCatalogError('No active products in the catalog yet.')
  }

  // Carries the originating conversation so the public catalog page can
  // hand it straight back on "Me lo llevo" (see quote-request/route.ts)
  // instead of having to guess which of the contact's conversations —
  // possibly on a different channel — to deliver the quote into. The id
  // is HMAC-signed (see catalog-link-token.ts) so a visitor can't swap
  // in another conversation's id.
  // Prefer the short /c/<slug> alias (migration 116) when the account
  // has a slug; fall back to /catalog/<uuid>. Both resolve to the same
  // page and the signed `?c=` token works through the rewrite.
  const catalogUrl = catalogUrlForConversation(
    accountId,
    account?.catalog_slug ?? null,
    conversationId,
  )

  try {
    await sendMessageToConversation(db, accountId, {
      conversationId,
      messageType: 'text',
      contentText: `Puedes ver nuestro catálogo completo aquí: ${catalogUrl}`,
      senderType,
    })
  } catch (err) {
    if (err instanceof SendMessageError) throw new SendCatalogError(err.message, err.status)
    throw err
  }

  return { catalogUrl }
}
