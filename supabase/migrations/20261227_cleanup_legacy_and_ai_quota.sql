-- MeGo v3.1.0: Remove legacy practice sync objects + add server-side daily AI rate limit

-- 1. Remove legacy practice sync table and one-time claim RPC
DROP FUNCTION IF EXISTS public.claim_legacy_sync(text);
DROP TABLE IF EXISTS public.daily_flow_sync;

-- 2. Server-enforced daily AI quota table
CREATE TABLE IF NOT EXISTS public.ai_usage_daily (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  usage_date date NOT NULL,
  call_count integer NOT NULL DEFAULT 0 CHECK (call_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, usage_date)
);

ALTER TABLE public.ai_usage_daily ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.ai_usage_daily FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.ai_usage_daily TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_usage_daily TO service_role;

DROP POLICY IF EXISTS "ai_usage_daily_select_own" ON public.ai_usage_daily;
CREATE POLICY "ai_usage_daily_select_own"
  ON public.ai_usage_daily
  FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id);

-- 3. Atomic server-only quota consumer (service_role only, SECURITY INVOKER)
CREATE OR REPLACE FUNCTION public.consume_ai_quota(
  p_user_id uuid,
  p_usage_date date,
  p_limit integer DEFAULT 30
)
RETURNS TABLE (allowed boolean, current_count integer, remaining integer)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  INSERT INTO public.ai_usage_daily (user_id, usage_date, call_count, updated_at)
  VALUES (p_user_id, p_usage_date, 1, now())
  ON CONFLICT (user_id, usage_date)
  DO UPDATE
    SET call_count = public.ai_usage_daily.call_count + 1,
        updated_at = now()
    WHERE public.ai_usage_daily.call_count < p_limit
  RETURNING public.ai_usage_daily.call_count INTO v_count;

  IF v_count IS NOT NULL THEN
    RETURN QUERY SELECT true, v_count, GREATEST(0, p_limit - v_count);
  ELSE
    SELECT d.call_count INTO v_count
    FROM public.ai_usage_daily d
    WHERE d.user_id = p_user_id AND d.usage_date = p_usage_date;
    RETURN QUERY SELECT false, COALESCE(v_count, p_limit), 0;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_ai_quota(uuid, date, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_ai_quota(uuid, date, integer) TO service_role;
