-- MeGo v2.5.0: Authenticated user-scoped sync state + legacy sync_id migration

-- 1. User-scoped state table
CREATE TABLE IF NOT EXISTS public.mego_user_state (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.mego_user_state ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.mego_user_state FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mego_user_state TO authenticated;

DROP POLICY IF EXISTS "mego_user_state_select_own" ON public.mego_user_state;
CREATE POLICY "mego_user_state_select_own"
  ON public.mego_user_state
  FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "mego_user_state_insert_own" ON public.mego_user_state;
CREATE POLICY "mego_user_state_insert_own"
  ON public.mego_user_state
  FOR INSERT
  TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "mego_user_state_update_own" ON public.mego_user_state;
CREATE POLICY "mego_user_state_update_own"
  ON public.mego_user_state
  FOR UPDATE
  TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "mego_user_state_delete_own" ON public.mego_user_state;
CREATE POLICY "mego_user_state_delete_own"
  ON public.mego_user_state
  FOR DELETE
  TO authenticated
  USING ((select auth.uid()) = user_id);

-- 2. Lock down legacy public.daily_flow_sync and track one-time migration
ALTER TABLE public.daily_flow_sync
  ADD COLUMN IF NOT EXISTS migrated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS migrated_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_daily_flow_sync_migrated_by
  ON public.daily_flow_sync (migrated_by);

ALTER TABLE public.daily_flow_sync ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public sync access" ON public.daily_flow_sync;
REVOKE ALL ON TABLE public.daily_flow_sync FROM PUBLIC, anon, authenticated;

-- 3. Authenticated-only claim RPC to safely migrate legacy sync_id data
CREATE OR REPLACE FUNCTION public.claim_legacy_sync(p_sync_id text)
RETURNS TABLE (payload jsonb, updated_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_clean_id text := btrim(coalesce(p_sync_id, ''));
  v_row record;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF v_clean_id = '' OR char_length(v_clean_id) > 120 THEN
    RETURN;
  END IF;

  SELECT s.payload, s.updated_at, s.migrated_by
  INTO v_row
  FROM public.daily_flow_sync s
  WHERE s.sync_id = v_clean_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_row.migrated_by IS NOT NULL AND v_row.migrated_by <> v_uid THEN
    RAISE EXCEPTION 'This legacy Sync ID has already been migrated to another account';
  END IF;

  IF v_row.migrated_by IS NULL THEN
    UPDATE public.daily_flow_sync
    SET migrated_by = v_uid,
        migrated_at = now()
    WHERE sync_id = v_clean_id;
  END IF;

  RETURN QUERY SELECT v_row.payload, v_row.updated_at;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_legacy_sync(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_legacy_sync(text) TO authenticated;
