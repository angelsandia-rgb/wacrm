-- ============================================================
-- 190_quote_delivery_image.sql — quotes can be sent as a picture
--
-- Adds 'image' to accounts.quote_delivery_mode (migration 109):
-- the quote breakdown is rendered as a PNG and sent like a photo
-- (Instagram DMs can't show a PDF). Idempotent.
-- ============================================================

ALTER TABLE public.accounts DROP CONSTRAINT IF EXISTS accounts_quote_delivery_mode_check;
ALTER TABLE public.accounts
  ADD CONSTRAINT accounts_quote_delivery_mode_check
  CHECK (quote_delivery_mode IN ('pdf', 'message', 'image'));
