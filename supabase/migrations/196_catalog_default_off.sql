-- ============================================================
-- 196_catalog_default_off.sql — new accounts don't share a catalog until the owner says so
--
-- VSR 2026-12-20: the owner never approved sharing the catalog page, yet
-- the AI was sending it. New accounts now start with catalog_delivery_mode
-- = 'off' (Settings → Catálogo turns it on). Existing accounts keep their
-- value, and a starter kit (hotel/clínica/dropshipping) still sets its own
-- mode when applied. Prices and product photos on request still work with
-- 'off'. Idempotent.
-- ============================================================

ALTER TABLE public.accounts ALTER COLUMN catalog_delivery_mode SET DEFAULT 'off';
