import { afterAll, beforeAll, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
const db = new PGlite()
const id = '00000000-0000-4000-8000-000000000001'
beforeAll(async () => {
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE accounts(id uuid PRIMARY KEY);
    CREATE TABLE conversations(id uuid PRIMARY KEY);
    CREATE TABLE quotes(id uuid PRIMARY KEY);
    CREATE TABLE messages(id uuid PRIMARY KEY);
    CREATE FUNCTION is_account_member(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT false';
    INSERT INTO accounts VALUES ('${id}'); INSERT INTO conversations VALUES ('${id}');
    INSERT INTO quotes VALUES ('${id}'); INSERT INTO messages VALUES ('${id}');
  `)
  await db.exec(await readFile('supabase/migrations/190_instagram_quote_followups.sql', 'utf8'))
}, 30_000)
afterAll(() => db.close())
it('enforces scheduling deduplication, due time, atomic claims and audit in Postgres', async () => {
  const insert = `INSERT INTO instagram_quote_followups(account_id, conversation_id, quote_id, quote_message_id, quoted_at, due_at, product_text)
    VALUES ('${id}','${id}','${id}','${id}','2026-11-27T12:00:00Z','2026-11-29T12:00:00Z','Sofá') ON CONFLICT (account_id,quote_id) DO NOTHING;`
  await db.exec(insert); await db.exec(insert)
  expect((await db.query('SELECT * FROM instagram_quote_followups')).rows).toHaveLength(1)
  await expect(db.exec("UPDATE instagram_quote_followups SET due_at = quoted_at + interval '24 hours'")).rejects.toThrow()
  const claims = await Promise.all([1, 2].map(() => db.query("UPDATE instagram_quote_followups SET status='sending' WHERE status='scheduled' RETURNING id")))
  expect(claims.reduce((n, r) => n + r.rows.length, 0)).toBe(1)
  await db.exec("UPDATE instagram_quote_followups SET status='blocked', reason='meta_window_unverified_or_expired'")
  const events = await db.query<{ status: string }>('SELECT status FROM instagram_quote_followup_events ORDER BY created_at')
  expect(events.rows.map(r => r.status)).toEqual(['scheduled', 'sending', 'blocked'])
  await db.exec('SET ROLE authenticated')
  expect((await db.query('SELECT * FROM instagram_quote_followups')).rows).toHaveLength(0)
  await expect(db.exec("UPDATE instagram_quote_followups SET status='scheduled'")).rejects.toThrow()
  await db.exec('RESET ROLE')
  await db.exec('GRANT SELECT, UPDATE ON messages TO authenticated; SET ROLE authenticated')
  await expect(db.exec("UPDATE messages SET instagram_window_evidence = '{}'::jsonb")).rejects.toThrow('server-owned')
  await db.exec('RESET ROLE')
})
