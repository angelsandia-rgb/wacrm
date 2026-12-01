import { ImageResponse } from 'next/og'
import { formatCurrency } from '@/lib/currency'
import type { Quote, QuoteItem } from '@/types'

const row = { display: 'flex', justifyContent: 'space-between', width: '100%' } as const

/** Renders a quote as a PNG — for channels/customers that should get a
 *  picture instead of a PDF (Instagram DMs can't show documents). Same
 *  content as `renderQuotePdf`. */
export async function renderQuoteImage(quote: Quote, items: QuoteItem[], accountName: string): Promise<Buffer> {
  const issuedDate = new Date(quote.created_at).toLocaleDateString('es-GT')
  const height = 330 + items.length * 64
  const res = new ImageResponse(
    (
      <div style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', background: '#ffffff', padding: 48, fontSize: 26, color: '#222222' }}>
        <div style={{ display: 'flex', fontSize: 40, fontWeight: 700 }}>{accountName}</div>
        <div style={{ display: 'flex', fontSize: 24, color: '#666666', marginBottom: 28 }}>Cotización — {issuedDate}</div>
        <div style={{ ...row, borderBottom: '2px solid #dddddd', paddingBottom: 10, fontSize: 22, color: '#777777' }}>
          <div style={{ display: 'flex' }}>Producto</div>
          <div style={{ display: 'flex' }}>Subtotal</div>
        </div>
        {items.map((item) => (
          <div key={item.id} style={{ ...row, borderBottom: '1px solid #eeeeee', padding: '14px 0' }}>
            <div style={{ display: 'flex', maxWidth: 720 }}>
              {item.quantity} × {item.description} ({formatCurrency(item.unit_price, quote.currency)} c/u)
            </div>
            <div style={{ display: 'flex' }}>{formatCurrency(item.line_total, quote.currency)}</div>
          </div>
        ))}
        <div style={{ ...row, marginTop: 24, fontSize: 34, fontWeight: 700 }}>
          <div style={{ display: 'flex' }}>Total</div>
          <div style={{ display: 'flex' }}>{formatCurrency(quote.total, quote.currency)}</div>
        </div>
      </div>
    ),
    { width: 1080, height },
  )
  return Buffer.from(await res.arrayBuffer())
}
