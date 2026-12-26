/** Re-encrypt every stored secret from the old ENCRYPTION_KEY to the new one.
 *
 *   OLD_ENCRYPTION_KEY=… NEW_ENCRYPTION_KEY=… npx tsx scripts/rotate-encryption-key.ts [--apply]
 *
 * Needs NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (from .env).
 * Keys come only from the environment — never pass them as arguments.
 * Dry run by default. Idempotent: a value that already decrypts with the
 * new key is skipped. Prints counts only, never values.
 * Plan: docs/ROTACION_ENCRYPTION_KEY.md. */
import 'dotenv/config'
import crypto from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { decryptWithKey } from '../src/lib/whatsapp/encryption'

// Every column the app writes with encrypt(). Re-check with the inventory
// query in the plan doc before running.
const COLUMNS: Record<string, string[]> = {
  ai_configs: ['api_key', 'embeddings_api_key'],
  whatsapp_config: ['zernio_api_key', 'zernio_webhook_secret', 'access_token', 'verify_token'],
  instagram_config: ['zernio_api_key', 'zernio_webhook_secret', 'access_token', 'verify_token'],
  facebook_config: ['zernio_api_key', 'zernio_webhook_secret'],
  google_calendar_config: ['access_token', 'refresh_token'],
  google_sheets_config: ['access_token', 'refresh_token'],
  shopify_config: ['access_token', 'client_secret', 'webhook_secret', 'recurrente_secret_key', 'recurrente_webhook_secret', 'meta_capi_token'],
  webhook_endpoints: ['secret'],
}

const HEX64 = /^[0-9a-f]{64}$/i
const OLD = process.env.OLD_ENCRYPTION_KEY ?? ''
const NEW = process.env.NEW_ENCRYPTION_KEY ?? ''
const apply = process.argv.includes('--apply')

function encryptWith(keyHex: string, text: string): string {
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), iv)
  const ct = c.update(text, 'utf8', 'hex') + c.final('hex')
  return `${iv.toString('hex')}:${ct}:${c.getAuthTag().toString('hex')}`
}

const tryDecrypt = (v: string, k: string) => {
  try { return decryptWithKey(v, k) } catch { return null }
}

async function main() {
  if (!HEX64.test(OLD) || !HEX64.test(NEW) || OLD === NEW) {
    throw new Error('Set OLD_ENCRYPTION_KEY and NEW_ENCRYPTION_KEY (64 hex chars each, different).')
  }
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } })
  const totals = { migrated: 0, alreadyNew: 0, unreadable: 0 }

  for (const [table, cols] of Object.entries(COLUMNS)) {
    // ponytail: small tables (dozens of rows), no pagination needed.
    const { data, error } = await db.from(table).select(['id', ...cols].join(','))
    if (error) throw new Error(`${table}: ${error.message}`)
    for (const row of (data ?? []) as unknown as Record<string, string | null>[]) {
      const patch: Record<string, string> = {}
      for (const col of cols) {
        const v = row[col]
        if (!v || !v.includes(':')) continue
        if (tryDecrypt(v, NEW) !== null) { totals.alreadyNew++; continue }
        const plain = tryDecrypt(v, OLD)
        if (plain === null) { totals.unreadable++; console.warn(`UNREADABLE ${table}.${col} id=${row.id}`); continue }
        patch[col] = encryptWith(NEW, plain)
        totals.migrated++
      }
      if (apply && Object.keys(patch).length) {
        const { error: upErr } = await db.from(table).update(patch).eq('id', row.id!)
        if (upErr) throw new Error(`${table} id=${row.id}: ${upErr.message}`)
      }
      if (Object.keys(patch).length) console.log(`${apply ? 'updated' : 'would update'} ${table} id=${row.id} (${Object.keys(patch).join(', ')})`)
    }
  }
  console.log(`${apply ? 'APPLIED' : 'DRY RUN'}:`, totals)
  if (totals.unreadable) process.exitCode = 1
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1) })
