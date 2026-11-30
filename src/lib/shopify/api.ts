import { createHmac, timingSafeEqual } from 'crypto'
import { checkMunicipio, departamentosOfMunicipio } from './gt-geo'
import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'

// Shopify Admin GraphQL (Settings → Shopify, migrations 173/175): a static
// shpat_ token from a legacy custom app, or a Dev Dashboard app's Client ID +
// secret traded for a 24 h token. The app needs read_products, read_inventory, read_orders,
// write_orders and write_draft_orders.
const API_VERSION = '2026-10'

export const SHOP_DOMAIN_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/

/** The store's manual payment methods, verbatim — the order's
 *  payment_gateway_names come from the transaction `gateway`, and the
 *  team/Dropify read them to know whether to collect cash on delivery. */
export const PAYMENT_GATEWAYS = {
  cod: 'Pago contra entrega (COD)',
  card: 'Tarjeta de crédito o débito (link de pago por WhatsApp)',
} as const
export type PaymentMethod = keyof typeof PAYMENT_GATEWAYS

export const ORDER_TAG = 'chat-sandia'
export const CARD_TAG = 'pago-tarjeta'

export class ShopifyError extends Error {
  constructor(message: string, readonly status = 502) { super(message) }
}

export interface ShopifyConfig {
  shop: string
  token: string
  ordersLive: boolean
  webhookSecret: string | null
  templateName: string | null
  templateLanguage: string
  recurrenteSecretKey: string | null
  /** Svix signing secret (whsec_…) of the Recurrente webhook that completes paid card drafts. */
  recurrenteWebhookSecret: string | null
  /** The store's commercial shipping coverage; null = no restriction. */
  shippingCoverage: ShippingCoverage | null
  /** Dev Dashboard apps only: fetches a fresh token (and caches it), used on a 401. */
  refreshToken?: () => Promise<string>
}

/** Client-credentials grant for Dev Dashboard apps. The app and the store
 *  must be in the same Shopify organization and the app installed on it. */
export async function fetchClientCredentialsToken(
  shop: string,
  clientId: string,
  clientSecret: string,
): Promise<{ token: string; expiresAt: Date }> {
  const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }),
    signal: AbortSignal.timeout(15_000),
  })
  const json = (await res.json().catch(() => null)) as
    | { access_token?: string; expires_in?: number; error?: string; error_description?: string }
    | null
  if (json?.error === 'shop_not_permitted') {
    throw new ShopifyError('Shopify no permite esta app en la tienda: la app y la tienda deben estar en la misma organización de Shopify y la app debe estar instalada en la tienda', 400)
  }
  if (!res.ok || !json?.access_token) {
    throw new ShopifyError(
      res.status === 400 || res.status === 401
        ? 'Shopify rechazó el Client ID o el Client secret'
        : json?.error_description || json?.error || `Shopify HTTP ${res.status}`,
      400,
    )
  }
  return { token: json.access_token, expiresAt: new Date(Date.now() + (json.expires_in ?? 86_399) * 1000) }
}

/** Decrypted config for `accountId`, or null when no store is connected.
 *  For client-credentials apps the cached token is refreshed ~60 s before
 *  it expires and written back encrypted. */
export async function loadShopifyConfig(db: SupabaseClient, accountId: string): Promise<ShopifyConfig | null> {
  const { data } = await db
    .from('shopify_config')
    .select('shop_domain, access_token, access_token_expires_at, client_id, client_secret, webhook_secret, orders_live, confirmation_template_name, confirmation_template_language, recurrente_secret_key, recurrente_webhook_secret, shipping_coverage')
    .eq('account_id', accountId)
    .maybeSingle()
  if (!data) return null
  const cfg: ShopifyConfig = {
    shop: data.shop_domain as string,
    token: decrypt(data.access_token as string),
    ordersLive: Boolean(data.orders_live),
    webhookSecret: data.webhook_secret ? decrypt(data.webhook_secret as string) : null,
    templateName: (data.confirmation_template_name as string | null) || null,
    templateLanguage: (data.confirmation_template_language as string | null) || 'es',
    recurrenteSecretKey: data.recurrente_secret_key ? decrypt(data.recurrente_secret_key as string) : null,
    recurrenteWebhookSecret: data.recurrente_webhook_secret ? decrypt(data.recurrente_webhook_secret as string) : null,
    shippingCoverage: (data.shipping_coverage as ShippingCoverage | null) ?? null,
  }
  if (data.client_id && data.client_secret) {
    const clientId = data.client_id as string
    const clientSecret = decrypt(data.client_secret as string)
    cfg.refreshToken = async () => {
      const { token, expiresAt } = await fetchClientCredentialsToken(cfg.shop, clientId, clientSecret)
      cfg.token = token
      // Best effort: a caller without write access still uses the fresh token.
      const { error } = await db.from('shopify_config')
        .update({ access_token: encrypt(token), access_token_expires_at: expiresAt.toISOString() })
        .eq('account_id', accountId)
      if (error) console.warn('[shopify] could not cache token:', error.message)
      return token
    }
    const expiresAt = data.access_token_expires_at ? Date.parse(data.access_token_expires_at as string) : 0
    if (expiresAt - Date.now() < 60_000) await cfg.refreshToken()
  }
  return cfg
}

export async function shopifyGraphql<T>(
  cfg: Pick<ShopifyConfig, 'shop' | 'token' | 'refreshToken'>,
  query: string,
  variables: Record<string, unknown> = {},
): Promise<T> {
  const post = () => fetch(`https://${cfg.shop}/admin/api/${API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': cfg.token },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(15_000),
  })
  let res = await post()
  if (res.status === 401 && cfg.refreshToken) {
    cfg.token = await cfg.refreshToken()
    res = await post()
  }
  if (res.status === 401 || res.status === 403) throw new ShopifyError('Shopify rechazó el token (revisa permisos de la app)', 401)
  const json = (await res.json().catch(() => null)) as { data?: T; errors?: { message: string }[] } | null
  if (!res.ok || !json || json.errors?.length || !json.data) {
    throw new ShopifyError(json?.errors?.map((e) => e.message).join('; ') || `Shopify HTTP ${res.status}`)
  }
  return json.data
}

// ---------------------------------------------------------------- products

interface ShopifyProductNode {
  title: string
  description: string
  featuredMedia: { preview: { image: { url: string } | null } | null } | null
  variants: {
    nodes: {
      id: string
      title?: string
      price: string
      inventoryQuantity: number | null
      inventoryPolicy: 'DENY' | 'CONTINUE'
      inventoryItem: { tracked: boolean } | null
    }[]
  }
}

/** One size/color of a multi-variant product (`products.variant_options`). */
export interface VariantOption {
  id: string
  title: string
  price: number
  available: boolean
}

export interface SyncedProduct {
  shopify_variant_id: string
  name: string
  price: number
  description: string | null
  image_url: string | null
  is_active: boolean
  variant_options: VariantOption[] | null
}

type VariantNode = ShopifyProductNode['variants']['nodes'][number]
const variantInStock = (v: VariantNode) =>
  !(v.inventoryItem?.tracked ?? false) || v.inventoryPolicy === 'CONTINUE' || (v.inventoryQuantity ?? 0) > 0

/** Pure mapping: one catalog row per Shopify product, keyed by its first
 *  variant. A product with several variants (sizes/colors) lists them all in
 *  `variant_options` and is active while any of them is in stock. */
export function mapShopifyProduct(p: ShopifyProductNode): SyncedProduct | null {
  const v = p.variants.nodes[0]
  if (!v) return null
  const desc = p.description.replace(/\s+/g, ' ').trim()
  const options = p.variants.nodes.length > 1
    ? p.variants.nodes.map((n) => ({ id: n.id, title: (n.title ?? '').trim(), price: Number(n.price) || 0, available: variantInStock(n) }))
    : null
  return {
    shopify_variant_id: v.id,
    name: p.title.trim(),
    price: Number(v.price) || 0,
    description: desc ? desc.slice(0, 300) : null,
    image_url: p.featuredMedia?.preview?.image?.url ?? null,
    is_active: options ? options.some((o) => o.available) : variantInStock(v),
    variant_options: options,
  }
}

const optionTokens = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[a-z0-9]+/g) ?? []

/** Pure: which catalog variant an order line means. `name` is the product
 *  name, optionally followed by the size/color ("Cachetero (M / Negro)",
 *  "Cachetero talla M negro"). Single-variant products need the exact name;
 *  a product with options needs exactly one available option whose words all
 *  appear after the name — otherwise `missing`/`unknown` so a person asks. */
export function resolveCatalogVariant(
  products: { name: string; price: number | string; shopify_variant_id: string; variant_options?: VariantOption[] | null }[],
  name: string,
): { ok: true; variantId: string; title: string; price: number } | { ok: false; reason: 'unknown' | 'missing_option' | 'unavailable_option'; product?: string } {
  const wanted = name.trim().toLowerCase()
  const product = products
    .filter((p) => wanted === p.name.trim().toLowerCase() || wanted.startsWith(`${p.name.trim().toLowerCase()} `) || wanted.startsWith(`${p.name.trim().toLowerCase()}(`))
    .sort((a, b) => b.name.length - a.name.length)[0]
  if (!product) return { ok: false, reason: 'unknown' }
  const options = product.variant_options ?? []
  if (!options.length) {
    return wanted === product.name.trim().toLowerCase()
      ? { ok: true, variantId: product.shopify_variant_id, title: product.name, price: Number(product.price) }
      : { ok: false, reason: 'unknown' }
  }
  const rest = new Set(optionTokens(wanted.slice(product.name.trim().length)))
  const matches = options.filter((o) => {
    const t = optionTokens(o.title)
    return t.length > 0 && t.every((tok) => rest.has(tok))
  })
  // "M" also matches inside "M / NEGRO" only when every word is present, so
  // prefer the most specific option ("XL NEGRO" over a hypothetical "NEGRO").
  const best = matches.sort((a, b) => optionTokens(b.title).length - optionTokens(a.title).length)
  const top = best.filter((o) => optionTokens(o.title).length === optionTokens(best[0]?.title ?? '').length)
  if (top.length !== 1) return { ok: false, reason: 'missing_option', product: product.name }
  if (!top[0].available) return { ok: false, reason: 'unavailable_option', product: `${product.name} (${top[0].title})` }
  return { ok: true, variantId: top[0].id, title: `${product.name} (${top[0].title})`, price: top[0].price }
}

/** Pure: every orderable variant id → its catalog line (web-form carts send
 *  the exact variant the customer picked). */
export function catalogVariantsById(
  products: { name: string; price: number | string; shopify_variant_id: string; variant_options?: VariantOption[] | null }[],
): Map<string, { name: string; price: number }> {
  const out = new Map<string, { name: string; price: number }>()
  for (const p of products) {
    const options = p.variant_options ?? []
    if (!options.length) out.set(p.shopify_variant_id, { name: p.name, price: Number(p.price) })
    for (const o of options) if (o.available) out.set(o.id, { name: `${p.name} (${o.title})`, price: o.price })
  }
  return out
}

// 20 products × 40 variants keeps the query under Shopify's 1000-point cost limit.
const PRODUCTS_QUERY = `query($cursor: String) {
  products(first: 20, after: $cursor, query: "status:active") {
    pageInfo { hasNextPage endCursor }
    nodes {
      title
      description(truncateAt: 400)
      featuredMedia { preview { image { url } } }
      variants(first: 40) { nodes { id title price inventoryQuantity inventoryPolicy inventoryItem { tracked } } }
    }
  }
}`

/** Pull active Shopify products into `products` (matched by
 *  shopify_variant_id). Previously-synced rows that are no longer active
 *  in Shopify are deactivated, never deleted (quotes may reference them). */
export async function syncShopifyProducts(db: SupabaseClient, accountId: string, userId: string) {
  const cfg = await loadShopifyConfig(db, accountId)
  if (!cfg) throw new ShopifyError('Shopify no está conectado', 400)

  const synced: SyncedProduct[] = []
  let cursor: string | null = null
  do {
    const data: { products: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: ShopifyProductNode[] } } =
      await shopifyGraphql(cfg, PRODUCTS_QUERY, { cursor })
    for (const node of data.products.nodes) {
      const row = mapShopifyProduct(node)
      if (row) synced.push(row)
    }
    cursor = data.products.pageInfo.hasNextPage ? data.products.pageInfo.endCursor : null
  } while (cursor)

  const { data: existing, error } = await db
    .from('products')
    .select('id, shopify_variant_id')
    .eq('account_id', accountId)
    .not('shopify_variant_id', 'is', null)
  if (error) throw new ShopifyError(error.message, 500)
  const idByVariant = new Map((existing ?? []).map((r) => [r.shopify_variant_id as string, r.id as string]))

  for (const row of synced) {
    const id = idByVariant.get(row.shopify_variant_id)
    const { error: writeError } = id
      ? await db.from('products').update(row).eq('id', id).eq('account_id', accountId)
      : await db.from('products').insert({ ...row, account_id: accountId, user_id: userId })
    if (writeError) throw new ShopifyError(writeError.message, 500)
  }

  const live = new Set(synced.map((r) => r.shopify_variant_id))
  const gone = [...idByVariant].filter(([variant]) => !live.has(variant)).map(([, id]) => id)
  if (gone.length) {
    await db.from('products').update({ is_active: false }).eq('account_id', accountId).in('id', gone)
  }
  await db.from('shopify_config').update({ last_sync_at: new Date().toISOString() }).eq('account_id', accountId)

  return { synced: synced.length, active: synced.filter((r) => r.is_active).length, deactivated: gone.length }
}

// ------------------------------------------------------------------ orders

export interface OrderRequest {
  lines: { variantId: string; quantity: number; price: number; title: string }[]
  fullName: string
  phone: string
  address: string
  departamento: string
  /** The real municipio: Dropi rejects a city that does not exist in the departamento. */
  municipio?: string
  payment: PaymentMethod
  currency: string
  note?: string
}

function splitName(fullName: string) {
  const parts = fullName.trim().split(/\s+/)
  return { firstName: parts.slice(0, -1).join(' ') || parts[0], lastName: parts.length > 1 ? parts[parts.length - 1] : '' }
}

/** Guatemala local numbers (8 digits) get +502; anything else is passed through as E.164-ish. */
export function normalizeGtPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '')
  // ponytail: GT-only default country; read accounts.default_country when a second country sells.
  if (digits.length === 8) return `+502${digits}`
  return digits ? `+${digits}` : ''
}

// Shopify's Guatemala zone codes, keyed by accent-free lowercase name.
const GT_DEPARTAMENTOS: Record<string, string> = {
  'alta verapaz': 'AVE', 'baja verapaz': 'BVE', chimaltenango: 'CMT', chiquimula: 'CQM',
  'el progreso': 'EPR', escuintla: 'ESC', guatemala: 'GUA', huehuetenango: 'HUE', izabal: 'IZA',
  jalapa: 'JAL', jutiapa: 'JUT', peten: 'PET', quetzaltenango: 'QUE', quiche: 'QUI', 'el quiche': 'QUI',
  retalhuleu: 'RET', sacatepequez: 'SAC', 'san marcos': 'SMA', 'santa rosa': 'SRO', solola: 'SOL',
  suchitepequez: 'SUC', totonicapan: 'TOT', zacapa: 'ZAC',
}

/** Pure: the municipio exists in that departamento (canonical list of 340,
 *  src/lib/shopify/gt-geo.ts). A misspelt or misplaced municipio is refused
 *  here, before an order exists, instead of by the supplier afterwards. */
export function municipioMatchesDepartamento(municipio: string, departamento: string): boolean {
  return checkMunicipio(municipio, departamento).ok
}

export function departamentoCode(name: string): string | undefined {
  const key = name.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase()
  if (GT_DEPARTAMENTOS[key]) return GT_DEPARTAMENTOS[key]
  // The model often writes the municipio where the departamento goes ("Villa
  // Canales", Casa Ceiba 2026-11-07). Only a name that exists in exactly one
  // departamento settles it; a homonym does not.
  const owners = departamentosOfMunicipio(name)
  return owners.length === 1 ? departamentoCode(owners[0]) : undefined
}

/** Departamento → the municipios the store delivers to, or '*' for all of it. */
export type ShippingCoverage = Record<string, string[] | '*'>

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase()

/** Pure: is the address inside the store's commercial coverage? Existing in
 *  the carrier's list is not enough. 'ambiguous' when the municipio needed to
 *  decide is missing or the departamento is unknown — never assumed covered. */
export function coverageVerdict(coverage: ShippingCoverage | null | undefined, departamento: string, municipio?: string | null): 'ok' | 'outside' | 'ambiguous' {
  if (!coverage) return 'ok'
  const code = departamentoCode(departamento)
  if (!code) return 'ambiguous'
  const covered = Object.entries(coverage).find(([d]) => departamentoCode(d) === code && fold(d) in GT_DEPARTAMENTOS)?.[1]
  if (!covered) return 'outside'
  if (covered === '*') return 'ok'
  if (!municipio?.trim()) return 'ambiguous'
  return covered.some((m) => fold(m) === fold(municipio)) ? 'ok' : 'outside'
}

/** Pure: the city sent to Shopify (and so to the supplier): the municipio
 *  spelt as in the canonical list when it is one, else what was given. */
function canonicalCity(municipio: string | undefined, departamento: string): string {
  if (!municipio?.trim()) return departamento
  const check = checkMunicipio(municipio, departamento)
  return check.ok ? check.municipio : municipio.trim()
}

/** Pure: the `orderCreate` input for a confirmed chat order. */
export function buildOrderInput(req: OrderRequest) {
  const total = req.lines.reduce((s, l) => s + l.price * l.quantity, 0)
  const money = (amount: number) => ({ shopMoney: { amount: amount.toFixed(2), currencyCode: req.currency } })
  const phone = normalizeGtPhone(req.phone)
  const address = {
    ...splitName(req.fullName),
    address1: req.address,
    city: canonicalCity(req.municipio, req.departamento),
    provinceCode: departamentoCode(req.departamento) ?? (req.municipio ? departamentoCode(req.municipio) : undefined),
    countryCode: 'GT',
    phone,
  }
  return {
    currency: req.currency,
    phone,
    lineItems: req.lines.map((l) => ({
      variantId: l.variantId, quantity: l.quantity, priceSet: money(l.price), requiresShipping: true,
    })),
    shippingAddress: address,
    billingAddress: address,
    shippingLines: [{ title: 'Envío gratis', priceSet: money(0) }],
    financialStatus: 'PENDING',
    transactions: [{ kind: 'SALE', status: 'PENDING', gateway: PAYMENT_GATEWAYS[req.payment], amountSet: money(total) }],
    tags: req.payment === 'card' ? [ORDER_TAG, CARD_TAG] : [ORDER_TAG],
    sourceName: ORDER_TAG,
    note: req.note,
    customAttributes: crmAttributes(req.note),
  }
}

const ORDER_CREATE = `mutation($order: OrderCreateOrderInput!) {
  orderCreate(order: $order, options: { inventoryBehaviour: DECREMENT_OBEYING_POLICY, sendReceipt: false }) {
    order { id name }
    userErrors { field message }
  }
}`

const DRAFT_ORDER_CREATE = `mutation($input: DraftOrderInput!) {
  draftOrderCreate(input: $input) {
    draftOrder { id name totalPriceSet { shopMoney { amount currencyCode } } }
    userErrors { field message }
  }
}`

/** Creates the Shopify order — a real one (→ Dropify → Dropi) only when
 *  the account turned `orders_live` on AND it's cash on delivery.
 *  Otherwise a draft order a human completes from Shopify admin: card
 *  orders always stay drafts until the Recurrente payment is confirmed,
 *  because a pending real order would ship right away and Dropi would
 *  collect it as cash on delivery. */
export async function createShopifyOrder(cfg: ShopifyConfig, req: OrderRequest) {
  const input = buildOrderInput(req)
  const total = req.lines.reduce((s, l) => s + l.price * l.quantity, 0)
  if (cfg.ordersLive && req.payment === 'cod') {
    const data = await shopifyGraphql<{ orderCreate: { order: { id: string; name: string } | null; userErrors: { message: string }[] } }>(
      cfg, ORDER_CREATE, { order: input },
    )
    const r = data.orderCreate
    if (!r.order) throw new ShopifyError(r.userErrors.map((e) => e.message).join('; ') || 'orderCreate failed', 422)
    return { id: r.order.id, name: r.order.name, draft: false, total, catalogTotal: total }
  }
  const data = await shopifyGraphql<{ draftOrderCreate: { draftOrder: { id: string; name: string; totalPriceSet?: { shopMoney: { amount: string } } } | null; userErrors: { message: string }[] } }>(
    cfg, DRAFT_ORDER_CREATE, {
      input: {
        phone: input.phone,
        lineItems: req.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
        shippingAddress: input.shippingAddress,
        billingAddress: input.billingAddress,
        shippingLine: { title: 'Envío gratis', priceWithCurrency: { amount: '0.00', currencyCode: req.currency } },
        tags: input.tags,
        note: [`Pago: ${PAYMENT_GATEWAYS[req.payment]}`, req.note].filter(Boolean).join('\n'),
        customAttributes: input.customAttributes,
      },
    },
  )
  const r = data.draftOrderCreate
  if (!r.draftOrder) throw new ShopifyError(r.userErrors.map((e) => e.message).join('; ') || 'draftOrderCreate failed', 422)
  // The draft prices each variant itself (Shopify's current price, discounts):
  // that total — not the catalog sum — is what a payment link may charge.
  const shopifyTotal = Number(r.draftOrder.totalPriceSet?.shopMoney.amount)
  return { id: r.draftOrder.id, name: r.draftOrder.name, draft: true, total: Number.isFinite(shopifyTotal) ? shopifyTotal : total, catalogTotal: total }
}

// ------------------------------------------------------------------- deals

/** The dropshipping kit's orders board (src/lib/verticals) and its order stage. */
export const ORDERS_PIPELINE_NAME = 'Pedidos'
export const ORDER_PLACED_STAGE_NAME = 'Pedido creado'
/** Web cash-on-delivery orders wait here until the customer confirms them
 *  by WhatsApp (src/lib/shopify/order-confirmation.ts). Optional stage. */
export const CONFIRM_STAGE_NAME = 'Por confirmar'
export const TO_CONFIRM_TAG = 'por-confirmar'
export const CONFIRMED_TAG = 'confirmado-whatsapp'
export const CANCEL_REQUESTED_TAG = 'cliente-cancela'
export const PAYMENT_CONFIRMED_STAGE_NAME = 'Pago confirmado'
export const SHIPPED_STAGE_NAME = 'Enviado'
export const DELIVERED_STAGE_NAME = 'Entregado'
/** Approved WhatsApp UTILITY template (Settings → Plantillas) used to tell a
 *  customer outside the 24 h window that their order shipped. Params: name,
 *  order number, tracking sentence. */
// ponytail: fixed template name per convention; make it a shopify_config column when a second store needs another name.

const sameName = (a: unknown, b: string) => String(a ?? '').trim().toLowerCase() === b.toLowerCase()

/** Stages of the "Pedidos" board that only the order code sets (an order
 *  exists, was paid, shipped…). The AI's move_deal marker never uses them:
 *  a chat lead jumped to "Pago confirmado" before any order existed, and its
 *  order card stayed there although cash on delivery was unpaid (Casa
 *  Ceiba, 2026-11-14). */
const ORDER_STATE_STAGE_NAMES = [
  CONFIRM_STAGE_NAME, ORDER_PLACED_STAGE_NAME, PAYMENT_CONFIRMED_STAGE_NAME, SHIPPED_STAGE_NAME, DELIVERED_STAGE_NAME,
]
export function isOrderStateStage(pipelineName: unknown, stageName: unknown): boolean {
  return sameName(pipelineName, ORDERS_PIPELINE_NAME) && ORDER_STATE_STAGE_NAMES.some((n) => sameName(stageName, n))
}

/** Pure: the "Pedidos" pipeline when the account has one, else its oldest
 *  (rows ordered oldest-first); within it the "Pedido creado" stage, else
 *  the first (rows ordered by position). */
export function pickOrderPipeline<T extends { name?: unknown }>(pipelines: T[]): T | null {
  return pipelines.find((p) => sameName(p.name, ORDERS_PIPELINE_NAME)) ?? pipelines[0] ?? null
}
export function pickOrderStage<T extends { name?: unknown }>(stages: T[]): T | null {
  return stages.find((s) => sameName(s.name, ORDER_PLACED_STAGE_NAME)) ?? stages[0] ?? null
}
/** "Pago confirmado" when the pipeline has it and it is ahead of the deal's
 *  current stage — never moves a deal backwards (e.g. already "Enviado"). */
export function pickPaidStage<T extends { id: string; name?: unknown; position?: unknown }>(
  stages: T[], currentStageId: string | null,
): T | null {
  return pickForwardStage(stages, currentStageId, PAYMENT_CONFIRMED_STAGE_NAME)
}

/** The stage named `name` when it is ahead of the deal's current stage; null
 *  when missing, current, or behind (a late/duplicate webhook never moves a
 *  deal backwards, and a null result means "nothing new to tell the customer"). */
export function pickForwardStage<T extends { id: string; name?: unknown; position?: unknown }>(
  stages: T[], currentStageId: string | null, name: string,
): T | null {
  const target = stages.find((s) => sameName(s.name, name))
  if (!target || target.id === currentStageId) return null
  const current = stages.find((s) => s.id === currentStageId)
  return current && Number(current.position) >= Number(target.position) ? null : target
}

/** Pure: the tracking sentence of a shipped-order message. */
export function trackingSentence(f: { tracking_company?: string | null; tracking_number?: string | null; tracking_url?: string | null }): string {
  if (f.tracking_number) {
    // Shopify's catch-all carrier ("Other"/"Otro") says nothing to the customer.
    const company = f.tracking_company?.trim()
    const via = company && !/^(other|otro|otra)$/i.test(company) ? ` (${company})` : ''
    return `Número de guía: ${f.tracking_number}${via}.${f.tracking_url ? ` Rastreo: ${f.tracking_url}` : ''}`
  }
  return 'El mensajero le contactará antes de la entrega.'
}

/** Reuse this order's deal or an unassigned open deal (or open one in the
 *  "Pedidos" pipeline — else the oldest — at "Pedido creado" — else the
 *  first stage). An open deal still sitting in the orders board's first
 *  stage ("Consulta") moves to "Pedido creado". */
export async function attachOrderToDeal(args: {
  db: SupabaseClient; accountId: string; userId: string; contactId: string
  order: { id: string; name: string; total: number }; currency: string
}): Promise<string> {
  const { db, accountId, userId, contactId, order, currency } = args
  const { data: existing, error: existingError } = await db.from('deals').select('id')
    .eq('account_id', accountId).eq('shopify_order_id', order.id).maybeSingle()
  if (existingError) throw new ShopifyError(`Order lookup failed: ${existingError.message}`)
  if (existing) return existing.id as string

  const fields: Record<string, unknown> = { title: `Pedido Shopify ${order.name}`, value: order.total, shopify_order_id: order.id }
  fields.shopify_confirmation_decision = null
  const { data: pipelines, error: pipelinesError } = await db
    .from('pipelines').select('id, name').eq('account_id', accountId)
    .order('created_at', { ascending: true })
  const pipeline = pickOrderPipeline(pipelines ?? [])
  if (pipelinesError) throw new ShopifyError(`Pipeline lookup failed: ${pipelinesError.message}`)
  if (!pipeline) throw new ShopifyError('No pipeline available for Shopify orders')
  const { data: stages, error: stagesError } = await db.from('pipeline_stages')
    .select('id, name').eq('pipeline_id', pipeline.id).order('position', { ascending: true })
  const stage = pickOrderStage(stages ?? [])
  if (stagesError) throw new ShopifyError(`Order stage lookup failed: ${stagesError.message}`)
  if (!stage) throw new ShopifyError('No stage available for Shopify orders')

  const { data: open, error: openError } = await db
    .from('deals').select('id, stage_id')
    .eq('account_id', accountId).eq('contact_id', contactId).eq('status', 'open')
    .is('shopify_order_id', null)
    .order('updated_at', { ascending: false }).limit(1).maybeSingle()
  if (openError) throw new ShopifyError(`Open deal lookup failed: ${openError.message}`)
  if (open) {
    if (stage && stages?.[0] && open.stage_id === stages[0].id && stage.id !== stages[0].id) fields.stage_id = stage.id
    const { data: linked, error } = await db.from('deals').update(fields).eq('id', open.id).eq('account_id', accountId)
      .is('shopify_order_id', null).select('id').maybeSingle()
    if (error) throw new ShopifyError(`Cannot link order: ${error.message}`)
    if (linked) return linked.id as string
  }
  const { data: deal, error } = await db.from('deals').insert({
    ...fields, account_id: accountId, user_id: userId, pipeline_id: pipeline.id, stage_id: stage.id,
    contact_id: contactId, currency, status: 'open',
  }).select('id').single()
  if (error) {
    // Concurrent deliveries may both miss the first lookup. The unique index
    // keeps one deal; only that conflict is recoverable without a webhook retry.
    if (error.code === '23505') {
      const { data: winner, error: winnerError } = await db.from('deals').select('id')
        .eq('account_id', accountId).eq('shopify_order_id', order.id).maybeSingle()
      if (!winnerError && winner) return winner.id as string
    }
    throw new ShopifyError(`Cannot create order deal: ${error.message}`)
  }
  if (!deal) throw new ShopifyError('Order deal was not created')
  return deal.id as string
}

// ---------------------------------------------------------------- webhooks

/** Pure: a web order is cash on delivery only when its payment gateway says
 *  so. A pending card/transfer order is NOT COD — asking that buyer to
 *  "confirm and pay on delivery" would promise a collection that won't happen. */
export function isCashOnDelivery(gatewayNames: string[] | null | undefined): boolean {
  return (gatewayNames ?? []).some((g) => /cash on delivery|contra ?entrega|\bcod\b/i.test(g))
}

/** Pure: every live package of the order delivered AND nothing left to
 *  ship. One delivered package of a split order is not a delivered order. */
export function orderFullyDelivered(
  fulfillments: { status?: string | null; shipment_status?: string | null }[],
  fulfillmentStatus: string | null | undefined,
): boolean {
  const live = fulfillments.filter((f) => f.status !== 'cancelled' && f.status !== 'failure')
  return live.length > 0 && String(fulfillmentStatus ?? '').toLowerCase() === 'fulfilled'
    && live.every((f) => f.shipment_status === 'delivered')
}

/** Pure: Dropify tagged the order after Dropi rejected it ("Dropi Sync Error"). */
export function hasDropiSyncError(tags: string | null | undefined): boolean {
  return (tags ?? '').split(',').some((t) => t.trim().toLowerCase() === 'dropi sync error')
}

/** Pure: Dropify's reason, from the order note ("- Nota Dropi: 3: La ciudad no existe…"). */
export function dropiSyncReason(note: string | null | undefined): string {
  const m = (note ?? '').match(/Nota Dropi:\s*(?:\d+:\s*)?([\s\S]*?)(?:\s*--\s*|$)/i)
  return (m?.[1] ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
}

/** Pure: the owner's next step for a Dropi rejection, by its reason. */
export function dropiFixHint(reason: string): string {
  if (/saldo|wallet|billetera/i.test(reason)) return 'Recargue la wallet de Dropi y reenvíe el pedido desde Dropify.'
  if (/token|autoriz|credencial|sesi[oó]n/i.test(reason)) return 'Renueve el token de Dropi en Dropify y reenvíe el pedido.'
  return 'Corrija los datos en Shopify y reenvíelo desde Dropify, o cancélelo si ya no procede.'
}

/** Pure: the CRM's note (origin, NIT) also as an order attribute — Dropify
 *  overwrites the note with its own when Dropi rejects the order. */
function crmAttributes(note: string | undefined) {
  return note ? [{ key: 'Chat Sandía', value: note }] : []
}

/** Shopify signs webhooks with base64 HMAC-SHA256 of the raw body. */
export function verifyShopifyHmac(rawBody: string, header: string | null, secret: string): boolean {
  if (!header) return false
  const expected = Buffer.from(createHmac('sha256', secret).update(rawBody, 'utf8').digest('base64'))
  const got = Buffer.from(header)
  return got.length === expected.length && timingSafeEqual(got, expected)
}

// ------------------------------------------------------------ order status

export interface OrderStatus {
  id?: string
  name: string
  createdAt: string
  cancelledAt: string | null
  displayFinancialStatus: string | null
  displayFulfillmentStatus: string
  phone: string | null
  shippingAddress: { phone: string | null } | null
  fulfillments: { displayStatus: string | null; trackingInfo: { company: string | null; number: string | null; url: string | null }[] }[]
}

const ORDER_FIELDS = `id name createdAt cancelledAt displayFinancialStatus displayFulfillmentStatus phone
  shippingAddress { phone }
  fulfillments(first: 5) { displayStatus trackingInfo { company number url } }`

const digitsTail = (p: string | null | undefined) => (p ?? '').replace(/\D/g, '').slice(-8)

/**
 * The customer's orders for an order-status question: the ones linked to
 * their deals (chat + web-store orders), plus any `#1234` they typed —
 * but only when that order's phone matches theirs, so a guessed number
 * never reveals someone else's order. Dropi's tracking reaches us through
 * the Shopify fulfillment Dropify writes back.
 */
export async function loadOrderStatuses(args: {
  db: SupabaseClient; accountId: string; contactId: string; contactPhone: string; text: string
}): Promise<OrderStatus[]> {
  const { db, accountId, contactId, contactPhone, text } = args
  const cfg = await loadShopifyConfig(db, accountId)
  if (!cfg) return []
  const { data: deals } = await db
    .from('deals').select('shopify_order_id')
    .eq('account_id', accountId).eq('contact_id', contactId).not('shopify_order_id', 'is', null)
    .order('updated_at', { ascending: false }).limit(3)
  const ids = (deals ?? []).map((d) => d.shopify_order_id as string)
  const found: OrderStatus[] = []
  if (ids.length) {
    // A draft is a registered order still waiting (card payment, or "Crear
    // pedidos reales" off): the customer must hear it exists, not be asked
    // for a number they never got. A completed draft reports its order.
    const data = await shopifyGraphql<{ nodes: ((OrderStatus & { status?: string; tags?: string[]; order?: OrderStatus | null }) | null)[] }>(
      cfg,
      `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Order { ${ORDER_FIELDS} } ... on DraftOrder { name createdAt status tags order { ${ORDER_FIELDS} } } } }`,
      { ids },
    )
    for (const n of data.nodes) {
      if (!n?.name) continue
      if (n.status === undefined) found.push(n)
      else if (n.order) found.push(n.order)
      else found.push(draftStatus(n.createdAt, (n.tags ?? []).includes(CARD_TAG)))
    }
  }
  const number = text.match(/(?:#|\b(?:pedido|orden)\s*(?:n[uú]mero\s*|no\.?\s*)?)\s?#?(\d{3,})/i)?.[1]
  if (number && !found.some((o) => o.name === `#${number}`)) {
    const data = await shopifyGraphql<{ orders: { nodes: OrderStatus[] } }>(
      cfg, `query($q: String!) { orders(first: 1, query: $q) { nodes { ${ORDER_FIELDS} } } }`, { q: `name:#${number}` },
    )
    const order = data.orders.nodes[0]
    const mine = digitsTail(contactPhone)
    if (order && mine && [order.phone, order.shippingAddress?.phone].some((p) => digitsTail(p) === mine)) found.push(order)
  }
  return found
}

/** A registered order that is still a draft — it has no order number yet. */
function draftStatus(createdAt: string, card: boolean): OrderStatus {
  return {
    name: 'Pedido registrado (aún sin número de pedido)', createdAt, cancelledAt: null,
    displayFinancialStatus: card
      ? 'PENDIENTE con tarjeta: el número de pedido llega por WhatsApp en cuanto se pague con el link enviado'
      : 'contra entrega, en confirmación: el número de pedido llega por WhatsApp al confirmarse',
    displayFulfillmentStatus: card ? 'aún no se prepara (espera el pago)' : 'aún no se prepara (en confirmación)',
    phone: null, shippingAddress: null, fulfillments: [],
  }
}

export interface ContactOrder {
  shopifyId: string
  title: string
  total: number
  /** A card order still waiting for its Recurrente payment (a draft). */
  awaitingPayment: boolean
  status: OrderStatus | null
}

/** The contact's Shopify orders for the inbox card ("¿cómo va la compra?"):
 *  every deal pointing at an order or a draft, newest first, with the live
 *  payment/preparation/tracking state of the real orders. Null when the
 *  account has no store connected. */
export async function listContactOrders(db: SupabaseClient, accountId: string, contactId: string): Promise<ContactOrder[] | null> {
  const cfg = await loadShopifyConfig(db, accountId)
  if (!cfg) return null
  const { data: deals } = await db
    .from('deals').select('title, value, shopify_order_id')
    .eq('account_id', accountId).eq('contact_id', contactId).not('shopify_order_id', 'is', null)
    .order('updated_at', { ascending: false }).limit(5)
  const rows = deals ?? []
  const ids = rows.map((d) => d.shopify_order_id as string).filter((id) => id.includes('/Order/'))
  const byId = new Map<string, OrderStatus>()
  if (ids.length) {
    const data = await shopifyGraphql<{ nodes: (OrderStatus | null)[] }>(
      cfg, `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Order { ${ORDER_FIELDS} } } }`, { ids },
    )
    for (const n of data.nodes) if (n?.id) byId.set(n.id, n)
  }
  return rows.map((d) => {
    const id = d.shopify_order_id as string
    return {
      shopifyId: id,
      title: d.title as string,
      total: Number(d.value) || 0,
      awaitingPayment: id.includes('/DraftOrder/'),
      status: byId.get(id) ?? null,
    }
  })
}

/** One prompt line per order — data for the model, not instructions. */
export function describeOrderStatuses(orders: OrderStatus[]): string {
  return orders.map((o) => {
    const tracking = o.fulfillments.flatMap((f) => f.trackingInfo.map((t) => [t.company, t.number, t.url].filter(Boolean).join(' ')))
      .filter(Boolean)
    const delivery = o.fulfillments.map((f) => f.displayStatus).filter(Boolean).join(', ')
    return `- ${o.name} (creado ${o.createdAt.slice(0, 10)})${o.cancelledAt ? ' CANCELADO' : ''}: pago ${o.displayFinancialStatus ?? 'desconocido'}, ` +
      `preparación ${o.displayFulfillmentStatus}${delivery ? `, entrega ${delivery}` : ''}, ` +
      (tracking.length ? `guía ${tracking.join(' / ')}` : 'aún sin número de guía')
  }).join('\n')
}

// -------------------------------------------------------------- recurrente

/** Recurrente hosted checkout for the exact order total (GTQ cents). */
export async function createRecurrenteCheckout(secretKey: string, args: { title: string; total: number; currency: string; orderId: string }) {
  const res = await fetch('https://app.recurrente.com/api/checkouts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SECRET-KEY': secretKey },
    body: JSON.stringify({
      items: [{ name: args.title, currency: args.currency, amount_in_cents: Math.round(args.total * 100), quantity: 1 }],
      metadata: { shopify_order_id: args.orderId },
    }),
    signal: AbortSignal.timeout(15_000),
  })
  const json = (await res.json().catch(() => null)) as { id?: string; checkout_url?: string; message?: string } | null
  if (!res.ok || !json?.checkout_url) throw new ShopifyError(`Recurrente: ${json?.message ?? `HTTP ${res.status}`}`, 502)
  // The id is what the checkout is read back by. Recurrente returns it; the
  // checkout URL also carries it (…/checkout-session/ch_…) as a fallback.
  const id = json.id ?? json.checkout_url.match(/\/(ch_[A-Za-z0-9]+)/)?.[1] ?? null
  return { id, url: json.checkout_url }
}

// ------------------------------------------------- Recurrente paid → order

/** Svix signature check (Recurrente webhooks): base64 HMAC-SHA256 of
 *  `${id}.${timestamp}.${body}` keyed with the base64 part of `whsec_…`;
 *  the header may carry several space-separated `v1,<sig>` values.
 *  Timestamps more than 5 minutes off are rejected (replay). */
export function verifySvixSignature(
  rawBody: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  const { id, timestamp, signature } = headers
  if (!id || !timestamp || !signature) return false
  if (Math.abs(nowSeconds - Number(timestamp)) > 300) return false
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
  const expected = Buffer.from(createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest('base64'))
  return signature.split(' ').some((part) => {
    const sig = Buffer.from(part.replace(/^v1,/, ''))
    return sig.length === expected.length && timingSafeEqual(sig, expected)
  })
}

export interface RecurrenteCheckout {
  status: 'unpaid' | 'paid' | 'payment_in_progress' | 'expired'
  total_in_cents: number
  currency: string
  metadata: Record<string, unknown> | null
}

/** Read a checkout back from Recurrente — the webhook body is never trusted for the payment state. */
export async function getRecurrenteCheckout(secretKey: string, checkoutId: string): Promise<RecurrenteCheckout> {
  const res = await fetch(`https://app.recurrente.com/api/checkouts/${encodeURIComponent(checkoutId)}`, {
    headers: { 'X-SECRET-KEY': secretKey },
    signal: AbortSignal.timeout(15_000),
  })
  const json = (await res.json().catch(() => null)) as (RecurrenteCheckout & { message?: string }) | null
  if (!res.ok || !json?.status) throw new ShopifyError(`Recurrente: ${json?.message ?? `HTTP ${res.status}`}`, 502)
  return json
}

/** Complete a draft as a PAID order (it then reaches Dropify/Dropi). Reuses
 *  the paid order on webhook retries. Anything else returns `held` with the
 *  reason, and nothing is released: a missing draft, an amount or currency
 *  mismatch (the same number in another currency is not a match), a draft no
 *  longer tied to an open purchase in the CRM, or stock that ran out after
 *  the payment link went out. */
export async function completePaidDraftOrder(
  cfg: Pick<ShopifyConfig, 'shop' | 'token' | 'refreshToken'>,
  draftId: string,
  expectedTotal: number,
  expectedCurrency: string,
  openPurchase: boolean,
): Promise<{ order: { id: string; name: string } } | { held: string }> {
  const { draftOrder } = await shopifyGraphql<{
    draftOrder: {
      status: string; totalPriceSet: { shopMoney: { amount: string; currencyCode: string } }
      order?: { id: string; name: string; displayFinancialStatus: string } | null
      lineItems?: { nodes: { title: string; quantity: number; variant: { id: string } | null }[] }
    } | null
  }>(cfg, `query($id: ID!) { draftOrder(id: $id) { status totalPriceSet { shopMoney { amount currencyCode } } order { id name displayFinancialStatus }
      lineItems(first: 50) { nodes { title quantity variant { id } } } } }`, { id: draftId })
  const mismatch = { held: 'el borrador no existe o su importe/moneda no coincide con lo cobrado' }
  if (!draftOrder) return mismatch
  const money = draftOrder.totalPriceSet.shopMoney
  if (money.currencyCode.toUpperCase() !== expectedCurrency.toUpperCase() || Math.abs(Number(money.amount) - expectedTotal) > 0.009) {
    console.warn(`[recurrente] ${draftId} total ${money.amount} ${money.currencyCode} != paid ${expectedTotal} ${expectedCurrency}, not completed`)
    return mismatch
  }
  if (draftOrder.status === 'COMPLETED') {
    if (!draftOrder.order || draftOrder.order.displayFinancialStatus !== 'PAID') return mismatch
    return { order: { id: draftOrder.order.id, name: draftOrder.order.name } }
  }
  // Eligibility is checked now, at payment time, not when the link went out.
  if (!openPurchase) return { held: 'la compra ya no está abierta en el CRM (cancelada, cerrada o desvinculada)' }
  const lines = (draftOrder.lineItems?.nodes ?? []).filter((l) => l.variant)
    .map((l) => ({ variantId: l.variant!.id, quantity: l.quantity, title: l.title }))
  const missing = lines.length ? await outOfStockTitles(cfg, lines) : []
  if (missing.length) return { held: `sin existencias al momento del pago: ${missing.join(', ')}` }
  // No paymentPending → Shopify records the order as paid.
  const data = await shopifyGraphql<{
    draftOrderComplete: { draftOrder: { order: { id: string; name: string } | null } | null; userErrors: { message: string }[] }
  }>(cfg, `mutation($id: ID!) { draftOrderComplete(id: $id, sourceName: "${ORDER_TAG}") {
      draftOrder { order { id name } } userErrors { message } } }`, { id: draftId })
  const order = data.draftOrderComplete.draftOrder?.order
  if (!order) throw new ShopifyError(data.draftOrderComplete.userErrors.map((e) => e.message).join('; ') || 'draftOrderComplete failed')
  return { order }
}

/** Lines the store can't cover right now. Shopify's inventory is Dropi's
 *  stock (Dropify syncs it), so this is the provider check before a payment
 *  link goes out. Untracked or "continue selling" variants never block. */
export async function outOfStockTitles(
  cfg: Pick<ShopifyConfig, 'shop' | 'token' | 'refreshToken'>,
  lines: { variantId: string; quantity: number; title: string }[],
): Promise<string[]> {
  const ids = lines.map((l) => (l.variantId.startsWith('gid://') ? l.variantId : `gid://shopify/ProductVariant/${l.variantId}`))
  const data = await shopifyGraphql<{ nodes: ({ id: string; inventoryQuantity: number | null; inventoryPolicy: string; inventoryItem: { tracked: boolean } } | null)[] }>(
    cfg, `query($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id inventoryQuantity inventoryPolicy inventoryItem { tracked } } } }`, { ids },
  )
  return lines.filter((l, i) => {
    const v = data.nodes[i]
    if (!v) throw new ShopifyError(`No se pudo verificar el inventario de ${l.title}`)
    return v && v.inventoryItem.tracked && v.inventoryPolicy === 'DENY' && (v.inventoryQuantity ?? 0) < l.quantity
  }).map((l) => l.title)
}

/** Add/remove order tags (staff filter on them in Shopify: por-confirmar,
 *  confirmado-whatsapp, cliente-cancela). */
export async function updateOrderTags(
  cfg: Pick<ShopifyConfig, 'shop' | 'token' | 'refreshToken'>,
  orderId: string,
  add: string[],
  remove: string[],
): Promise<void> {
  const m = `mutation($id: ID!, $add: [String!]!, $remove: [String!]!) {
    a: tagsAdd(id: $id, tags: $add) { userErrors { message } }
    r: tagsRemove(id: $id, tags: $remove) { userErrors { message } }
  }`
  const data = await shopifyGraphql<{ a: { userErrors: { message: string }[] }; r: { userErrors: { message: string }[] } }>(
    cfg, m, { id: orderId, add, remove },
  )
  const errors = [...data.a.userErrors, ...data.r.userErrors].map((e) => e.message)
  if (errors.length) throw new ShopifyError(errors.join('; '))
}

