-- ============================================================
-- 191_quote_branding.sql — logo and note on image quotes
--
-- Used by the image quote (quote_delivery_mode = 'image', migration 190):
--   quote_logo_url — logo shown top-right of the quote picture
--   quote_note     — closing line, e.g. "Tiempo de entrega 18 días…"
-- Both optional. Idempotent.
-- ============================================================

ALTER TABLE public.accounts ADD COLUMN IF NOT EXISTS quote_logo_url TEXT;
ALTER TABLE public.accounts ADD COLUMN IF NOT EXISTS quote_note TEXT;
