-- MeGo v3.3.x: 동시 저장 충돌 방지 (리비전 번호 + 서버 시각)
-- 목적: 두 기기가 거의 동시에 저장할 때 늦게 쓴 쪽이 먼저 쓴 쪽 기록을 통째로 덮지 않게 한다.
-- 적용 순서: 이 SQL을 먼저 적용한 뒤 index.html을 배포한다. (index.html은 이 함수가 없으면 예전 방식으로 저장한다)
-- 기존 데이터는 바꾸지 않는다. revision 칸만 0으로 추가된다.

-- 1. 리비전 칸
ALTER TABLE public.mego_user_state
  ADD COLUMN IF NOT EXISTS revision bigint NOT NULL DEFAULT 0;

-- 2. 어떤 방식으로 저장하든(예전 버전 앱의 upsert 포함) 리비전을 올리고 시각은 서버 시각으로
CREATE OR REPLACE FUNCTION public.mego_user_state_bump_revision()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.revision := GREATEST(COALESCE(NEW.revision, 0), 1);
  ELSIF NEW.revision IS NULL OR NEW.revision <= OLD.revision THEN
    NEW.revision := OLD.revision + 1;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS mego_user_state_bump_revision ON public.mego_user_state;
CREATE TRIGGER mego_user_state_bump_revision
  BEFORE INSERT OR UPDATE ON public.mego_user_state
  FOR EACH ROW EXECUTE FUNCTION public.mego_user_state_bump_revision();

-- 3. 조건부 저장: 내가 마지막으로 본 리비전(p_base_revision)이 그대로일 때만 저장
--    다르면 저장하지 않고 지금 클라우드 상태를 돌려준다 → 앱이 합친 뒤 다시 저장
CREATE OR REPLACE FUNCTION public.save_mego_state(p_payload jsonb, p_base_revision bigint)
RETURNS TABLE (saved boolean, new_revision bigint, server_updated_at timestamptz, current_payload jsonb)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_rev bigint;
  v_at timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'Invalid payload';
  END IF;
  IF octet_length(p_payload::text) > 5000000 THEN
    RAISE EXCEPTION 'Payload too large';
  END IF;

  -- 기존 행이 있으면 리비전이 같을 때만 갱신
  UPDATE public.mego_user_state s
     SET payload = p_payload,
         revision = s.revision + 1
   WHERE s.user_id = v_uid
     AND s.revision = COALESCE(p_base_revision, -1)
  RETURNING s.revision, s.updated_at INTO v_rev, v_at;

  IF FOUND THEN
    RETURN QUERY SELECT true, v_rev, v_at, NULL::jsonb;
    RETURN;
  END IF;

  -- 행이 아예 없으면 새로 만든다 (첫 저장)
  INSERT INTO public.mego_user_state AS s (user_id, payload, revision)
  VALUES (v_uid, p_payload, 1)
  ON CONFLICT (user_id) DO NOTHING
  RETURNING s.revision, s.updated_at INTO v_rev, v_at;

  IF FOUND THEN
    RETURN QUERY SELECT true, v_rev, v_at, NULL::jsonb;
    RETURN;
  END IF;

  -- 충돌: 저장하지 않고 지금 상태를 돌려줌
  RETURN QUERY
    SELECT false, s.revision, s.updated_at, s.payload
      FROM public.mego_user_state s
     WHERE s.user_id = v_uid;
END;
$$;

REVOKE ALL ON FUNCTION public.save_mego_state(jsonb, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_mego_state(jsonb, bigint) TO authenticated;
