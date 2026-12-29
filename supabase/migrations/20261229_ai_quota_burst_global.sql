-- MeGo v3.3.x: AI 호출 제한 보강
-- 1) 같은 사람이 너무 빨리 연달아 부르는 것 막기 (기본 5초 간격)
-- 2) 앱 전체 하루 상한 (새 계정을 많이 만들어 한도를 늘리는 것 막기)
-- 적용 순서: 이 SQL을 먼저 적용한 뒤 Edge Function(parse-daily-flow)을 다시 배포한다.
-- 기존 consume_ai_quota와 ai_usage_daily는 그대로 둔다.

CREATE TABLE IF NOT EXISTS public.ai_usage_global_daily (
  usage_date date PRIMARY KEY,
  call_count integer NOT NULL DEFAULT 0 CHECK (call_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ai_usage_global_daily ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ai_usage_global_daily FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_usage_global_daily TO service_role;

CREATE OR REPLACE FUNCTION public.consume_ai_quota_v2(
  p_user_id uuid,
  p_usage_date date,
  p_limit integer DEFAULT 30,
  p_global_limit integer DEFAULT 1000,
  p_min_interval_seconds integer DEFAULT 5
)
RETURNS TABLE (allowed boolean, reason text, current_count integer, remaining integer, retry_after_seconds integer)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
  v_last timestamptz;
  v_global integer;
  v_wait integer;
BEGIN
  -- 같은 사람의 행을 잠가서 동시에 여러 번 불러도 순서대로 센다
  INSERT INTO public.ai_usage_daily (user_id, usage_date, call_count, updated_at)
  VALUES (p_user_id, p_usage_date, 0, '-infinity')
  ON CONFLICT (user_id, usage_date) DO NOTHING;

  SELECT d.call_count, d.updated_at INTO v_count, v_last
  FROM public.ai_usage_daily d
  WHERE d.user_id = p_user_id AND d.usage_date = p_usage_date
  FOR UPDATE;

  IF v_count >= p_limit THEN
    RETURN QUERY SELECT false, 'daily_limit', v_count, 0, NULL::integer;
    RETURN;
  END IF;

  IF p_min_interval_seconds > 0 AND v_last > now() - make_interval(secs => p_min_interval_seconds) THEN
    v_wait := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_last + make_interval(secs => p_min_interval_seconds) - now())))::integer);
    RETURN QUERY SELECT false, 'too_fast', v_count, GREATEST(0, p_limit - v_count), v_wait;
    RETURN;
  END IF;

  -- 앱 전체 하루 상한
  INSERT INTO public.ai_usage_global_daily AS g (usage_date, call_count, updated_at)
  VALUES (p_usage_date, 1, now())
  ON CONFLICT (usage_date) DO UPDATE
    SET call_count = g.call_count + 1, updated_at = now()
    WHERE g.call_count < p_global_limit
  RETURNING g.call_count INTO v_global;

  IF v_global IS NULL THEN
    RETURN QUERY SELECT false, 'global_limit', v_count, GREATEST(0, p_limit - v_count), NULL::integer;
    RETURN;
  END IF;

  UPDATE public.ai_usage_daily d
     SET call_count = d.call_count + 1, updated_at = now()
   WHERE d.user_id = p_user_id AND d.usage_date = p_usage_date
  RETURNING d.call_count INTO v_count;

  RETURN QUERY SELECT true, 'ok', v_count, GREATEST(0, p_limit - v_count), NULL::integer;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_ai_quota_v2(uuid, date, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_ai_quota_v2(uuid, date, integer, integer, integer) TO service_role;
