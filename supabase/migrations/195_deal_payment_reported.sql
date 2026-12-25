-- ============================================================
-- 195_deal_payment_reported.sql — "posible venta": the customer says they paid
--
-- Accounts rarely mark deals as won (4 of 251 in 90 days), so the panel
-- could never show what Sandía actually sold. When a customer writes that
-- they paid / deposited / transferred / are sending the receipt, flag the
-- newest open deal of that conversation's contact. The team confirms the
-- sale with one tap (deal card → "Confirmar venta"); nothing is marked won
-- automatically.
--
-- A trigger (not app code) so every inbound path — Meta webhook, Zernio,
-- Instagram/Facebook — is covered in one place. It can never block a
-- message insert: any error is swallowed. Text only: a receipt photo with
-- no caption is not detected. Checked on 90 days of real customer
-- messages (2026-12-24): 21 hits, 18 actual payments, 3 "I'll send it
-- soon" — fine, since a person confirms. Idempotent.
-- ============================================================

ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS payment_reported_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.flag_deal_payment_reported()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.content_text ~* '\m(ya pagu[eé]|ya pagamos|ya (hice|hicimos|realic[eé]|realizamos) (el |la )?(pago|dep[oó]sito|transferencia)|deposit[eé]|transfer[ií]|(env[ií]o|mando|adjunto|comparto|remito) (el |la )?(comprobante|pago|boleta)|comprobante de (pago|dep[oó]sito|transferencia)|boleta de dep[oó]sito)\M' THEN
    UPDATE public.deals d
       SET payment_reported_at = now()
     WHERE d.id = (
       SELECT d2.id
         FROM public.deals d2
         JOIN public.conversations c ON c.id = NEW.conversation_id
        WHERE d2.account_id = c.account_id
          AND d2.status = 'open'
          AND d2.payment_reported_at IS NULL
          AND (d2.conversation_id = c.id OR d2.contact_id = c.contact_id)
        ORDER BY d2.created_at DESC
        LIMIT 1
     );
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.flag_deal_payment_reported() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_flag_deal_payment_reported ON public.messages;
CREATE TRIGGER trg_flag_deal_payment_reported
  AFTER INSERT ON public.messages
  FOR EACH ROW
  WHEN (NEW.sender_type = 'customer' AND NEW.content_text IS NOT NULL)
  EXECUTE FUNCTION public.flag_deal_payment_reported();
