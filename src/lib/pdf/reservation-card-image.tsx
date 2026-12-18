import { ImageResponse } from 'next/og'

/** `accounts.reservation_card` (migration 192). */
export interface ReservationCardConfig {
  footer?: string
  check_in_note?: string
  check_out_note?: string
  note?: string
  /** `DayOfWeek` keys ('mon', 'tue', …); the note shows only when a night falls on one. */
  note_weekdays?: string[]
}

export interface ReservationCardData {
  accountName: string
  logoUrl?: string | null
  guestName?: string | null
  /** 'Habitación' | 'Paquete' */
  itemLabel: string
  item: string
  checkIn: string
  checkOut: string
  headcount: string
  total: string
  depositLabel: string
  deposit: string
  /** "Su reservación aún no está confirmada." + how it gets confirmed. */
  status: string
  note?: string | null
  footer?: string | null
  checkInNote?: string | null
  checkOutNote?: string | null
}

const flex = { display: 'flex' } as const
const BLUE = '#1d4f9e'
const MUTED = '#5b6573'

function Row({ label, value, sub }: { label: string; value: string; sub?: string | null }) {
  return (
    <div style={{ ...flex, padding: '15px 0', borderBottom: '1px solid #e3e7ee' }}>
      <div style={{ ...flex, width: 300, color: MUTED }}>{label}</div>
      <div style={{ ...flex, flexDirection: 'column', flex: 1 }}>
        <div style={flex}>{value}</div>
        {sub ? <div style={{ ...flex, fontSize: 20, color: MUTED, marginTop: 3 }}>{sub}</div> : null}
      </div>
    </div>
  )
}

/** The hotel close as a booking slip (design approved by Villa San
 *  Ricardo, 2026-12-15) — replaces the text summary for accounts with
 *  `reservation_card` set. */
export async function renderReservationCardImage(d: ReservationCardData): Promise<Buffer> {
  const footerLines = (d.footer ?? '').split('\n').filter(Boolean)
  const height =
    880 + (d.guestName ? 60 : 0) + (d.note ? 130 : 0) + footerLines.length * 30 +
    (d.checkInNote ? 26 : 0) + (d.checkOutNote ? 26 : 0)
  const res = new ImageResponse(
    (
      <div style={{ ...flex, flexDirection: 'column', width: '100%', height: '100%', background: '#ffffff', color: '#1c2430', fontSize: 26 }}>
        <div style={{ ...flex, alignItems: 'center', background: BLUE, height: 230, padding: '0 56px', gap: 34 }}>
          {d.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={d.logoUrl} width={180} height={180} style={{ objectFit: 'cover', borderRadius: 4 }} alt="" />
          ) : null}
          <div style={{ ...flex, flexDirection: 'column', color: '#ffffff' }}>
            <div style={{ ...flex, fontSize: 46 }}>Solicitud de reservación</div>
            <div style={{ ...flex, fontSize: 22, opacity: 0.9, marginTop: 6 }}>{d.accountName}</div>
          </div>
        </div>
        <div style={{ ...flex, flexDirection: 'column', padding: '44px 56px 30px' }}>
          {d.guestName ? (
            <div style={{ ...flex, marginBottom: 26 }}>
              A nombre de:&nbsp;<span style={{ fontWeight: 700 }}>{d.guestName}</span>
            </div>
          ) : null}
          <Row label={d.itemLabel} value={d.item} />
          <Row label="Entrada" value={d.checkIn} sub={d.checkInNote} />
          <Row label="Salida" value={d.checkOut} sub={d.checkOutNote} />
          <Row label="Huéspedes" value={d.headcount} />
          <div style={{ ...flex, flexDirection: 'column', marginTop: 30, border: `2px solid ${BLUE}`, borderRadius: 6 }}>
            <div style={{ ...flex, justifyContent: 'space-between', padding: '18px 26px', fontSize: 27 }}>
              <span>Total</span>
              <span>{d.total}</span>
            </div>
            <div style={{ ...flex, justifyContent: 'space-between', padding: '18px 26px', fontSize: 30, fontWeight: 700, color: '#173e80', background: '#f1f5fb', borderTop: '1px solid #d5ddea' }}>
              <span>{d.depositLabel}</span>
              <span>{d.deposit}</span>
            </div>
          </div>
          <div style={{ ...flex, marginTop: 26, fontSize: 24, lineHeight: 1.45 }}>{d.status}</div>
          {d.note ? (
            <div style={{ ...flex, marginTop: 20, padding: '16px 22px', background: '#fbf6ea', borderLeft: '5px solid #c99a2e', fontSize: 22, lineHeight: 1.4 }}>
              {d.note}
            </div>
          ) : null}
          {footerLines.length ? (
            <div style={{ ...flex, flexDirection: 'column', marginTop: 34, paddingTop: 20, borderTop: '1px solid #e3e7ee', fontSize: 19, color: MUTED, lineHeight: 1.55 }}>
              {footerLines.map((l, i) => <div key={i} style={flex}>{l}</div>)}
            </div>
          ) : null}
        </div>
      </div>
    ),
    { width: 1080, height },
  )
  return Buffer.from(await res.arrayBuffer())
}
