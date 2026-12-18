-- ============================================================
-- 192_reservation_card.sql — hotel close sent as a picture
--
-- When set, the hotel close summary (room, dates, guests, total, deposit)
-- goes out as a branded PNG card instead of the text summary. Null = the
-- text summary, as before. Shape (all keys optional):
--   {
--     "footer":         "Km. 82.5 …\nReservaciones +502 …",
--     "check_in_note":  "A partir de las 3:00 p. m.",
--     "check_out_note": "Hasta las 12:00 del mediodía",
--     "note":           "Lunes y martes el restaurante está cerrado…",
--     "note_weekdays":  ["mon", "tue"]   -- note shown only when a night
--                                           falls on one of these days;
--                                           omitted = always shown
--   }
-- The logo is quote_logo_url, else catalog_banner_url. Idempotent.
-- ============================================================

ALTER TABLE public.accounts ADD COLUMN IF NOT EXISTS reservation_card JSONB;
