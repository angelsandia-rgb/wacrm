/**
 * Contacts the AI must never answer: staff, family/personal chats and
 * suppliers that share the business's WhatsApp number (VSR 2026-10-09:
 * asked "¿Está el Enterovid en su pañalera?" in a family chat, the bot
 * invented "Sí, va el Enterovid…"). The team marks them with a plain
 * contact tag — no new UI, the tag picker already exists.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { hasFeature } from '@/lib/features/flags'

const MUTE_TAGS = new Set(['interno', 'personal', 'proveedor', 'sin ia'])
/** With the account flag `ai_test_contacts_only`, only contacts with this tag get the AI. */
const TEST_TAG = 'prueba ia'

const tagKey = (name: string | null | undefined) => (name ?? '').normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase()

export function isAiMuteTag(name: string | null | undefined): boolean {
  return MUTE_TAGS.has(tagKey(name))
}

/** Pure: whether the AI stays out, from the contact's tags and the test-only switch. */
export function aiSilencedByTags(tagNames: (string | null | undefined)[], testOnly: boolean): boolean {
  return tagNames.some(isAiMuteTag) || (testOnly && !tagNames.some((n) => tagKey(n) === TEST_TAG))
}

/** True when the contact carries a mute tag — or, given the account and
 *  with its test-only switch on, when it is not tagged "Prueba IA". Fails
 *  open (false) on a read error — a lookup hiccup must not silence real guests. */
export async function contactMutesAi(db: SupabaseClient, contactId: string | null | undefined, accountId?: string): Promise<boolean> {
  if (!contactId) return false
  try {
    const { data, error } = await db.from('contact_tags').select('tags(name)').eq('contact_id', contactId)
    if (error || !Array.isArray(data)) return false
    const names = data.flatMap((row) => {
      const tags = (row as { tags?: { name?: string } | { name?: string }[] | null }).tags
      return (Array.isArray(tags) ? tags : [tags]).map((t) => t?.name)
    })
    let testOnly = false
    if (accountId) {
      const { data: account, error: accountError } = await db.from('accounts').select('feature_flags').eq('id', accountId).maybeSingle()
      testOnly = !accountError && hasFeature(account?.feature_flags, 'ai_test_contacts_only')
    }
    return aiSilencedByTags(names, testOnly)
  } catch {
    return false
  }
}

/**
 * Another business selling TO this number: its auto-greeting, its sales
 * rep's intro or its broadcast promos (VSR 2026-11-28/30: the AI replied to
 * a coat shop as if it were the seller, and to a furniture promo). Only the
 * seller's own voice counts — a guest asking "¿tienen promoción?" never matches.
 */
const VENDOR_VOICE = [
  /bienvenid[@oa]s? a .{1,40}\b(shop|store|tienda|boutique)\b/i,
  /te saluda .{1,30}(asesor|un gusto asesorarte)|ser[eé] tu asesor[ae]? de ventas/i,
  /gracias por (tu )?inter[eé]s(arte)? en nuestros? (producto|servicio|marca)/i,
  /haz tu pedido|aparta el tuyo|preparando los pedidos/i,
  /visa ?cuotas/i,
  /datos para (confirmar|completar) tu (compra|pedido)/i,
  /nos comparte sus datos para el env[ií]o/i,
  // "Bienvenid@" with the @ is a store auto-greeting tic (VSR 2026-12-08: moños shop).
  /bienvenid@/i,
  /precios? de env[ií]o|para continuar con tu pedido/i,
  // VSR 2026-12-18: a clothes seller a teammate wrote to; the AI answered
  // as the buyer ("Busco talla M") and gave the hotel's address.
  /qu[eé] producto te interesa/i,
  /env[ií]o (totalmente|completamente) gratis/i,
  /qu[eé] tall\w* (buscas|necesitas|usas|ocupas)/i,
  /para adquirir\w*.{0,40}\b(tus|sus) datos/i,
  /\b(tu|su) pedido (fue|ha sido) (ingresado|registrado|recibido)/i,
  // VSR 2026-12-20: business auto-replies. The AI answered Ara Importaciones'
  // as a buyer, and sent Gente Creativa (an ad agency) a "Paquetes" banner.
  /responderemos tu mensaje/i,
  /indicarme (el|qu[eé]) producto/i,
  /gracias por escribir\w* a\b|gracias por comunicarte con nosotros/i,
  /a qu[eé] se dedica (tu|su) negocio/i,
  /\bte atiende [A-ZÁÉÍÓÚ][a-záéíóúñ]+/,
]

export function isVendorThread(messages: { role: string; content: string }[]): boolean {
  return messages.some((m) => m.role === 'user' && VENDOR_VOICE.some((re) => re.test(m.content)))
}

const textKey = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase()

/**
 * The reply only repeats something a teammate already wrote in this thread
 * (VSR 2026-11-29: staff had asked a vendor for "3 por favor"; the AI sent
 * "3 por favor" again, placing a second order). Never the bot's to send.
 */
export function echoesStaffMessage(reply: string, messages: { role: string; content: string; senderType?: string }[]): boolean {
  const key = textKey(reply)
  return key.length > 0 && messages.some((m) => m.senderType === 'agent' && textKey(m.content) === key)
}
