-- #2 공정 테이블과 #6 웨이퍼 생성기를 설치한 후 관리자 계정으로 실행한다.
BEGIN;
SET LOCAL search_path = pg_catalog;

-- 기존 관리자 설정이 하나라도 있는 항목에는 시연용 버전을 추가하지 않는다.
INSERT INTO bandoche.thresholds
  (equipment_id, metric, unit, limit_unit, target, normal_limit, warning_limit,
   version, effective_from, changed_by, reason)
SELECT 'INS-01', d.metric, 'µm', 'µm', d.target, d.normal_limit, d.warning_limit,
       1, timestamptz 'epoch', current_user, '웨이퍼 검사 시연용 초기 기준 (#5)'
FROM (VALUES ('thickness_um', 775, 5, 10), ('ttv_um', NULL, 4, 6))
     AS d(metric, target, normal_limit, warning_limit)
WHERE NOT EXISTS (
  SELECT 1 FROM bandoche.thresholds t WHERE t.equipment_id = 'INS-01'
    AND t.metric = d.metric AND t.method IS NULL
)
ON CONFLICT DO NOTHING;

-- 최초 소급 판정과 이후 INSERT 모두 같은 규칙을 적용한다.
CREATE OR REPLACE FUNCTION bandoche.assess_wafer(m bandoche.measurements)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  rule bandoche.thresholds%ROWTYPE;
  valid_points boolean;
  avg_um numeric;
  spread_um numeric;
  observed numeric;
  distance numeric;
  verdict text;
  active_id bigint;
BEGIN
  IF m.stage <> 'inspect' THEN RETURN; END IF;

  -- 같은 설비의 상태 전이를 직렬화한다. 산화 설비는 대상에서 제외한다.
  PERFORM 1 FROM bandoche.equipment
  WHERE equipment_id = m.equipment_id AND process = 'wafer'
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT count(*) FILTER (WHERE x > 0 AND x < 'Infinity'::numeric) = 5,
         avg(x), max(x) - min(x)
  INTO valid_points, avg_um, spread_um
  FROM unnest(m.points_um) AS p(x);

  -- 기준 부재 시 해당 항목의 판정 행이 없다. 향후 기준을 과거 검사에 소급하지 않는다.
  FOR rule IN
    SELECT DISTINCT ON (t.metric) t.*
    FROM bandoche.thresholds t
    WHERE t.equipment_id = m.equipment_id AND t.method IS NULL
      AND t.metric IN ('thickness_um', 'ttv_um') AND t.effective_from <= m.measured_at
    ORDER BY t.metric, t.effective_from DESC
  LOOP
    IF EXISTS (
      SELECT 1 FROM bandoche.assessments a JOIN bandoche.thresholds t USING (threshold_id)
      WHERE a.measurement_id = m.measurement_id AND t.metric = rule.metric
    ) THEN CONTINUE; END IF;

    observed := NULL;
    distance := NULL;
    active_id := NULL;
    IF valid_points AND rule.unit IN ('µm','μm','um') AND rule.limit_unit IN ('µm','μm','um')
       AND rule.warning_limit < 'Infinity'::numeric THEN
      IF rule.metric = 'thickness_um' AND m.thickness_um = avg_um
         AND rule.target < 'Infinity'::numeric THEN
        observed := avg_um;
        distance := abs(observed - rule.target);
      ELSIF rule.metric = 'ttv_um' AND m.ttv_um = spread_um THEN
        observed := spread_um;
        distance := spread_um;
      END IF;
    END IF;

    verdict := CASE
      WHEN distance IS NULL THEN 'pending'
      WHEN distance <= rule.normal_limit THEN 'normal'
      WHEN distance <= rule.warning_limit THEN 'warning'
      ELSE 'danger'
    END;

    -- 결측은 알람을 변경하지 않는다. 주의와 위험 사이의 등급 변경은 판정 행에 남긴다.
    IF verdict = 'normal' THEN
      UPDATE bandoche.alarms SET cleared_at = m.measured_at
      WHERE equipment_id = m.equipment_id AND metric = rule.metric
        AND method IS NULL AND position IS NULL AND cleared_at IS NULL
        AND opened_at <= m.measured_at;
    ELSIF verdict IN ('warning','danger') THEN
      SELECT alarm_id INTO active_id FROM bandoche.alarms
      WHERE equipment_id = m.equipment_id AND metric = rule.metric
        AND method IS NULL AND position IS NULL AND cleared_at IS NULL;
      IF NOT FOUND THEN
        INSERT INTO bandoche.alarms (equipment_id, metric, opened_at)
        VALUES (m.equipment_id, rule.metric, m.measured_at)
        RETURNING alarm_id INTO active_id;
      END IF;
    END IF;

    INSERT INTO bandoche.assessments (measurement_id, threshold_id, level, value, alarm_id)
    VALUES (m.measurement_id, rule.threshold_id, verdict, observed, active_id);
  END LOOP;
END;
$$;
REVOKE EXECUTE ON FUNCTION bandoche.assess_wafer(bandoche.measurements)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION bandoche.on_wafer_inspection()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  PERFORM bandoche.assess_wafer(NEW);
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION bandoche.on_wafer_inspection() FROM PUBLIC, anon, authenticated;

-- 설치 도중 예약 작업의 행이 빠지지 않게 한다. 최초 1회만 시간순으로 처리한다.
LOCK TABLE bandoche.measurements IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE
  m bandoche.measurements%ROWTYPE;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgrelid = 'bandoche.measurements'::regclass
    AND tgname = 'wafer_inspection_insert'
  ) THEN
    FOR m IN SELECT * FROM bandoche.measurements WHERE stage = 'inspect'
             ORDER BY measured_at, measurement_id
    LOOP
      PERFORM bandoche.assess_wafer(m);
    END LOOP;
  END IF;
END;
$$;

CREATE OR REPLACE TRIGGER wafer_inspection_insert
AFTER INSERT ON bandoche.measurements
FOR EACH ROW WHEN (NEW.stage = 'inspect')
EXECUTE FUNCTION bandoche.on_wafer_inspection();

-- 완료 검사 두 항목이 모두 유효한 장만 집계한다. 두 항목이 모두 위험이어도 불량은 한 장이다.
CREATE OR REPLACE FUNCTION bandoche.wafer_quality(
  p_equipment_id text, p_from timestamptz, p_to timestamptz
) RETURNS TABLE (inspected bigint, defective bigint, defect_rate_pct numeric)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  WITH completed AS (
    SELECT m.wafer_id, bool_or(a.level = 'danger') AS failed
    FROM bandoche.measurements m
    JOIN bandoche.equipment e ON e.equipment_id = m.equipment_id
    JOIN bandoche.assessments a ON a.measurement_id = m.measurement_id
    JOIN bandoche.thresholds t ON t.threshold_id = a.threshold_id AND t.equipment_id = m.equipment_id
    WHERE e.process = 'wafer' AND m.stage = 'inspect'
      AND t.metric IN ('thickness_um','ttv_um') AND t.method IS NULL
      AND (p_equipment_id IS NULL OR m.equipment_id = p_equipment_id)
      AND (p_from IS NULL OR m.measured_at >= p_from)
      AND (p_to IS NULL OR m.measured_at < p_to)
    GROUP BY m.wafer_id
    HAVING count(DISTINCT t.metric) = 2 AND bool_and(a.level <> 'pending')
  )
  SELECT count(*), count(*) FILTER (WHERE failed),
         round(100.0 * count(*) FILTER (WHERE failed) / NULLIF(count(*), 0), 1)
  FROM completed;
$$;
REVOKE EXECUTE ON FUNCTION bandoche.wafer_quality(text,timestamptz,timestamptz)
  FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  reader text;
BEGIN
  FOR reader IN SELECT rolname FROM pg_roles WHERE rolname IN ('fabscope_dashboard','bandoche_app') LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION bandoche.wafer_quality(text,timestamptz,timestamptz) TO %I', reader);
  END LOOP;
END;
$$;

COMMIT;
