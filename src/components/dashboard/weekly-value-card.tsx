'use client'

import { useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { useAuth } from '@/hooks/use-auth'
import { formatCurrencyTotals } from '@/lib/currency'
import { loadWeeklyValue, type WeeklyValue } from '@/lib/dashboard/weekly-value'

/** "Esta semana con Sandía" — the value report every account sees first. */
export function WeeklyValueCard() {
  const t = useTranslations('Dashboard.weekly')
  const { accountId, account, defaultCurrency } = useAuth()
  const [data, setData] = useState<WeeklyValue | null>(null)

  useEffect(() => {
    if (!accountId) return
    let cancelled = false
    loadWeeklyValue(createClient(), accountId, account?.timezone || 'America/Guatemala')
      .then((v) => { if (!cancelled) setData(v) })
      .catch((err) => console.error('[dashboard] weekly value failed:', err))
    return () => { cancelled = true }
  }, [accountId, account?.timezone])

  const stats = data
    ? [
        { label: t('chats'), value: data.chatsAttended.toLocaleString() },
        { label: t('night'), value: data.nightChats.toLocaleString() },
        { label: t('payments'), value: data.paymentsReported.toLocaleString() },
        {
          label: t('sales', { count: data.salesConfirmed }),
          value: formatCurrencyTotals(data.salesValue, { fallbackCurrency: defaultCurrency }),
        },
      ]
    : null

  return (
    <section className="weekly-card rounded-xl border border-primary/30 bg-primary/5 p-5">
      <h2 className="text-base font-semibold text-foreground">{t('title')}</h2>
      <div className="mt-3 grid grid-cols-2 gap-4 lg:grid-cols-4">
        {(stats ?? Array.from({ length: 4 }, () => null)).map((s, i) => (
          <div key={i}>
            <p className="text-[26px] leading-none font-bold tabular-nums text-foreground">
              {s ? s.value : <span className="inline-block h-6 w-12 animate-pulse rounded bg-muted" />}
            </p>
            <p className="mt-1.5 text-sm text-muted-foreground">{s?.label ?? ' '}</p>
          </div>
        ))}
      </div>
      {data && data.paymentsReported > data.salesConfirmed && (
        <p className="mt-3 text-sm text-muted-foreground">{t('confirmHint')}</p>
      )}
    </section>
  )
}
