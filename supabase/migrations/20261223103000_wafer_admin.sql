-- #9. 공정 테이블(#2)과 웨이퍼 판정(#7) 설치 후 SQL Editor에서 실행한다. 다시 실행해도 된다.
-- 앱 계정에 테이블 쓰기 권한을 주지 않고, 웨이퍼 기준의 새 버전을 추가하는 이 함수만 실행하게 한다.
BEGIN;
SET LOCAL search_path = pg_catalog;

CREATE OR REPLACE FUNCTION bandoche.save_wafer_threshold(
  p_equipment text, p_metric text, p_target numeric, p_normal numeric, p_warning numeric,
  p_by text, p_reason text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  next_version integer;
BEGIN
  -- 두께 판정(#7)은 검사기의 두 항목만 사용한다. NULL이 섞여도 통과하지 않게 참인 경우만 허용한다.
  IF (p_equipment = 'INS-01'
      AND coalesce(btrim(p_by), '') <> '' AND coalesce(btrim(p_reason), '') <> ''
      AND p_normal >= 0 AND p_normal < p_warning AND p_warning < 'Infinity'::numeric
      AND CASE p_metric
            WHEN 'thickness_um' THEN p_warning < p_target AND p_target < 'Infinity'::numeric
            WHEN 'ttv_um' THEN p_target IS NULL
            ELSE false END) IS NOT TRUE
  THEN RAISE EXCEPTION 'invalid wafer threshold'; END IF;

  -- 동시에 저장해도 버전 번호가 겹치지 않게 한다.
  PERFORM pg_advisory_xact_lock(hashtext(p_equipment || p_metric));
  SELECT coalesce(max(version), 0) + 1 INTO next_version FROM bandoche.thresholds
    WHERE equipment_id = p_equipment AND metric = p_metric AND method IS NULL;
  INSERT INTO bandoche.thresholds
    (equipment_id, metric, unit, limit_unit, target, normal_limit, warning_limit,
     version, effective_from, changed_by, reason)
  VALUES (p_equipment, p_metric, 'µm', 'µm', p_target, p_normal, p_warning,
    next_version, clock_timestamp(), btrim(p_by), btrim(p_reason));
  RETURN next_version;
END;
$$;

REVOKE EXECUTE ON FUNCTION bandoche.save_wafer_threshold(text,text,numeric,numeric,numeric,text,text)
  FROM PUBLIC, anon, authenticated;
DO $$
DECLARE reader text;
BEGIN
  FOR reader IN SELECT rolname FROM pg_roles WHERE rolname IN ('fabscope_dashboard','bandoche_app') LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION bandoche.save_wafer_threshold(text,text,numeric,numeric,numeric,text,text) TO %I', reader);
  END LOOP;
END $$;
COMMIT;
