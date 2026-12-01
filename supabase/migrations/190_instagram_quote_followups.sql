-- Disabled by default: the application requires ESTILO_INSTAGRAM_FOLLOWUP_ACCOUNT_ID.
-- Only trusted server code may create/update jobs or evidence; team members can read audit.
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS instagram_window_evidence jsonb;

CREATE FUNCTION public.guard_instagram_window_evidence() RETURNS trigger LANGUAGE plpgsql
  SET search_path = public AS $$
BEGIN
  IF current_user NOT IN ('postgres', 'supabase_admin', 'service_role') THEN
    IF (TG_OP = 'INSERT' AND NEW.instagram_window_evidence IS NOT NULL)
      OR (TG_OP = 'UPDATE' AND NEW.instagram_window_evidence IS DISTINCT FROM OLD.instagram_window_evidence) THEN
      RAISE EXCEPTION 'Instagram window evidence is server-owned';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_instagram_window_evidence BEFORE INSERT OR UPDATE ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.guard_instagram_window_evidence();

CREATE TABLE public.instagram_quote_followups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  quote_id uuid NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  quote_message_id uuid NOT NULL REFERENCES messages(id),
  quoted_at timestamptz NOT NULL,
  due_at timestamptz NOT NULL,
  product_text text NOT NULL,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','sending','sent','cancelled','blocked','uncertain')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  finished_at timestamptz,
  sent_message_id text,
  UNIQUE (account_id, quote_id),
  CHECK (due_at = quoted_at + interval '48 hours')
);
CREATE INDEX instagram_quote_followups_due ON public.instagram_quote_followups(account_id, due_at) WHERE status = 'scheduled';
ALTER TABLE public.instagram_quote_followups ENABLE ROW LEVEL SECURITY;
CREATE POLICY instagram_quote_followups_read ON public.instagram_quote_followups FOR SELECT TO authenticated
  USING (is_account_member(account_id));
GRANT SELECT ON public.instagram_quote_followups TO authenticated;
GRANT ALL ON public.instagram_quote_followups TO service_role;

CREATE TABLE public.instagram_quote_followup_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES instagram_quote_followups(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  status text NOT NULL,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.instagram_quote_followup_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY instagram_quote_followup_events_read ON public.instagram_quote_followup_events FOR SELECT TO authenticated
  USING (is_account_member(account_id));
GRANT SELECT ON public.instagram_quote_followup_events TO authenticated;
GRANT ALL ON public.instagram_quote_followup_events TO service_role;
CREATE FUNCTION public.audit_instagram_quote_followup() RETURNS trigger LANGUAGE plpgsql
  SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO instagram_quote_followup_events(job_id, account_id, status, reason)
  VALUES (NEW.id, NEW.account_id, NEW.status, NEW.reason);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.audit_instagram_quote_followup() FROM PUBLIC;
CREATE TRIGGER instagram_quote_followup_audit AFTER INSERT OR UPDATE OF status
  ON public.instagram_quote_followups FOR EACH ROW EXECUTE FUNCTION public.audit_instagram_quote_followup();
