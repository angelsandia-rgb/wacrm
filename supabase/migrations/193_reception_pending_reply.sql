-- ============================================================
-- 193_reception_pending_reply.sql — tell the guest when reception takes over at night
--
-- Hotel vertical: when the AI hands a request to reception (cancellation,
-- payment, a pending case) OUTSIDE business hours (8 pm–8 am), it used to
-- send the guest nothing (VSR 2026-12-18: a guest asked to cancel/keep a
-- night at 9 pm and got no answer at all). When set, this text goes to the
-- guest once per night. Null = silent, as before. Idempotent.
-- ============================================================

ALTER TABLE public.ai_configs ADD COLUMN IF NOT EXISTS reception_pending_reply TEXT;
