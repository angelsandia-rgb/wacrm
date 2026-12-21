-- ============================================================
-- 194_catalog_delivery_off.sql — let an account turn its catalog off
--
-- catalog_delivery_mode = 'off': the AI never sends or offers a catalog
-- link/PDF/photos and the public catalog page answers 404. Prices are
-- still answered from the products data. VSR 2026-12-20: the owner never
-- approved sharing the catalog page. Idempotent.
-- ============================================================

ALTER TABLE public.accounts DROP CONSTRAINT IF EXISTS accounts_catalog_delivery_mode_check;
ALTER TABLE public.accounts ADD CONSTRAINT accounts_catalog_delivery_mode_check
  CHECK (catalog_delivery_mode IN ('digital', 'pdf', 'photos', 'off'));
