import type { SupabaseClient } from '@supabase/supabase-js'
import { renderReservationCardImage, type ReservationCardConfig } from '@/lib/pdf/reservation-card-image'
import { buildMediaPath } from '@/lib/storage/upload-media'
import { sendMessageToConversation } from '@/lib/whatsapp/send-message'
import type { StayCard } from './hotel-stay-estimate'

export const RESERVATION_CARD_STATUS =
  'Su reservación aún no está confirmada. Central de Reservaciones le enviará el número de cuenta; la reservación queda confirmada al recibir el anticipo.'

/** The account's weekday note applies when any night falls on one of its days (none listed = always). */
export function cardNote(config: ReservationCardConfig, nightDays: string[]): string | null {
  if (!config.note?.trim()) return null
  const days = config.note_weekdays ?? []
  return days.length === 0 || nightDays.some((d) => days.includes(d)) ? config.note.trim() : null
}

/**
 * Sends the hotel close as the account's booking-slip picture. Returns
 * false — and sends nothing — when the account has no
 * `reservation_card` or the picture can't be built, so the caller falls
 * back to the text summary.
 */
export async function sendReservationCard(
  db: SupabaseClient,
  accountId: string,
  conversationId: string,
  card: StayCard,
  caption?: string,
): Promise<boolean> {
  let mediaUrl: string
  try {
    const [{ data: account }, { data: conv }] = await Promise.all([
      db.from('accounts').select('name, quote_logo_url, catalog_banner_url, reservation_card').eq('id', accountId).maybeSingle(),
      db.from('conversations').select('contacts(name)').eq('id', conversationId).eq('account_id', accountId).maybeSingle(),
    ])
    const config = account?.reservation_card as ReservationCardConfig | null | undefined
    if (!account || !config) return false
    const contact = (conv as { contacts?: { name?: string | null } | { name?: string | null }[] | null } | null)?.contacts
    const guestName = (Array.isArray(contact) ? contact[0]?.name : contact?.name)?.trim() || null

    const png = await renderReservationCardImage({
      ...card,
      accountName: account.name,
      logoUrl: account.quote_logo_url ?? account.catalog_banner_url ?? null,
      guestName,
      status: RESERVATION_CARD_STATUS,
      note: cardNote(config, card.nightDays),
      footer: config.footer ?? null,
      checkInNote: config.check_in_note ?? null,
      checkOutNote: config.check_out_note ?? null,
    })
    const path = buildMediaPath(accountId, `solicitud-${conversationId}.png`)
    const { error } = await db.storage.from('chat-media').upload(path, png, { cacheControl: '3600', upsert: true, contentType: 'image/png' })
    if (error) throw error
    mediaUrl = db.storage.from('chat-media').getPublicUrl(path).data.publicUrl
  } catch (err) {
    console.error('[reservation-card] falling back to text close:', err)
    return false
  }
  // Outside the try: a failed send must not be retried as text (it may
  // have reached the guest).
  await sendMessageToConversation(db, accountId, {
    conversationId,
    messageType: 'image',
    mediaUrl,
    contentText: caption ?? null,
    senderType: 'bot',
  })
  return true
}
