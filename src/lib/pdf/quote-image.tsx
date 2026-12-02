import { ImageResponse } from 'next/og'
import { formatCurrency } from '@/lib/currency'
import type { Quote, QuoteItem } from '@/types'

export interface QuoteImageBranding {
  /** `accounts.quote_logo_url` — shown top-right instead of the name. */
  logoUrl?: string | null
  /** First quoted product's photo (`products.image_url`). */
  photoUrl?: string | null
  /** Quoted products' descriptions (measurements, features). */
  details?: string[]
  /** `accounts.quote_note`, e.g. "Tiempo de entrega 18 días…". */
  note?: string | null
}

const flex = { display: 'flex' } as const
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)

/** Renders a quote as a PNG — for channels/customers that should get a
 *  picture instead of a PDF (Instagram DMs can't show documents). Laid
 *  out like the businesses' own hand-made quotes: title + logo, items,
 *  total, details, product photo, delivery note. */
export async function renderQuoteImage(
  quote: Quote,
  items: QuoteItem[],
  accountName: string,
  branding: QuoteImageBranding = {},
): Promise<Buffer> {
  const { logoUrl, photoUrl, details = [], note } = branding
  const money = (n: number) => formatCurrency(n, quote.currency)
  const res = new ImageResponse(
    (
      <div style={{ ...flex, flexDirection: 'column', width: '100%', height: '100%', background: '#ffffff', padding: 56, color: '#111111', fontSize: 28 }}>
        <div style={{ ...flex, justifyContent: 'space-between', alignItems: 'center', marginBottom: 40 }}>
          <div style={{ ...flex, flexDirection: 'column' }}>
            <div style={{ ...flex, fontSize: 64, letterSpacing: -1 }}>Cotización</div>
            <div style={{ ...flex, fontSize: 22, color: '#777777' }}>{new Date(quote.created_at).toLocaleDateString('es-GT')}</div>
          </div>
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logoUrl} height={130} style={{ objectFit: 'contain' }} alt="" />
          ) : (
            <div style={{ ...flex, fontSize: 36 }}>{accountName}</div>
          )}
        </div>
        <div style={{ ...flex, gap: 40 }}>
          <div style={{ ...flex, flexDirection: 'column', flex: 1, gap: 10 }}>
            {items.map((item) => (
              <div key={item.id} style={flex}>
                {item.quantity} × {cap(item.description)}: {money(item.line_total)}
              </div>
            ))}
            <div style={{ ...flex, fontSize: 44, marginTop: 24 }}>Total {money(quote.total)}</div>
            {details.map((d, i) => (
              <div key={i} style={{ ...flex, fontSize: 24, color: '#333333', marginTop: i === 0 ? 24 : 4 }}>
                {cap(d)}
              </div>
            ))}
            {note ? <div style={{ ...flex, fontSize: 22, color: '#555555', marginTop: 28 }}>{note}</div> : null}
          </div>
          {photoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={photoUrl} width={420} height={420} style={{ objectFit: 'cover', borderRadius: 8 }} alt="" />
          ) : null}
        </div>
      </div>
    ),
    { width: 1080, height: 860 + items.length * 40 },
  )
  return Buffer.from(await res.arrayBuffer())
}
