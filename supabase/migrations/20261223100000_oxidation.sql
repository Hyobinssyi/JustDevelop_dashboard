-- 산화 공정 (#10, #11, #13). 공통 공정 스키마(#2)와 pg_cron 설치 후 SQL Editor에서 실행한다.
-- 수치는 docs/process-criteria.md의 가상 시연용 값이다.
BEGIN;
SET LOCAL search_path = pg_catalog;

ALTER TABLE bandoche.equipment ADD COLUMN IF NOT EXISTS description text;
INSERT INTO bandoche.equipment (equipment_id, process, name)
VALUES ('FUR-02', 'oxidation', '확산로 2') ON CONFLICT DO NOTHING;
UPDATE bandoche.equipment SET description = '수평형 확산로. 보트의 입구·중앙·출구 웨이퍼를 한 장씩 검사합니다.'
WHERE process = 'oxidation' AND description IS NULL;

INSERT INTO bandoche.thresholds
  (equipment_id, metric, method, unit, limit_unit, target, normal_limit, warning_limit,
   version, effective_from, changed_by, reason)
SELECT e.equipment_id, c.metric, c.method, c.unit, c.limit_unit, c.target, c.normal_limit, c.warning_limit,
       1, timestamptz '2026-01-01 00:00:00+00', '초기 설정', '팀 시연 판정표'
FROM bandoche.equipment e
CROSS JOIN (VALUES
  ('oxide_thickness_nm', 'dry', 'nm', '%', 100::numeric, 3::numeric, 5::numeric),
  ('oxide_thickness_nm', 'wet', 'nm', '%', 500, 3, 5),
  ('furnace_temp_c', 'dry', '°C', '°C', 1000, 5, 10),
  ('furnace_temp_c', 'wet', '°C', '°C', 1000, 5, 10),
  ('nonuniformity_pct', 'dry', '%', '%', NULL, 2, 4),
  ('nonuniformity_pct', 'wet', '%', '%', NULL, 2, 4)
) AS c(metric, method, unit, limit_unit, target, normal_limit, warning_limit)
WHERE e.process = 'oxidation'
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS bandoche.oxidation_sample_clock (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  next_at timestamptz NOT NULL
);
ALTER TABLE bandoche.oxidation_sample_clock ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON bandoche.oxidation_sample_clock FROM PUBLIC, anon, authenticated;
-- 첫 실행에서 최근 2시간을 채운다.
INSERT INTO bandoche.oxidation_sample_clock (next_at)
VALUES (date_bin('10 minutes', now() - interval '2 hours', timestamptz 'epoch'))
ON CONFLICT DO NOTHING;

-- 아직 판정하지 않은 산화 측정값을 측정 순서대로 판정하고 알람을 발생·해제한다.
CREATE OR REPLACE FUNCTION bandoche.assess_oxidation(p_from timestamptz, p_to timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  item record;
  rule bandoche.thresholds%ROWTYPE;
  diff numeric;
  lvl text;
  alarm bigint;
BEGIN
  FOR item IN
    SELECT m.measurement_id, m.equipment_id, m.measured_at, r.method, r.started_at, w.position,
      CASE m.stage WHEN 'hold' THEN 'furnace_temp_c' WHEN 'oxide' THEN 'oxide_thickness_nm'
        ELSE 'nonuniformity_pct' END AS metric,
      CASE m.stage WHEN 'hold' THEN round(m.furnace_temp_c::numeric, 1) WHEN 'oxide' THEN m.oxide_thickness_nm
        ELSE m.nonuniformity_pct END AS value
    FROM bandoche.measurements m
    JOIN bandoche.equipment e ON e.equipment_id = m.equipment_id AND e.process = 'oxidation'
    JOIN bandoche.process_runs r ON r.run_id = m.run_id
    LEFT JOIN bandoche.run_wafers w ON w.run_id = m.run_id AND w.wafer_id = m.wafer_id
    -- 온도 판정은 산화 유지 구간에만 적용한다.
    WHERE m.stage IN ('hold', 'oxide', 'uniformity') AND m.measured_at BETWEEN p_from AND p_to
      AND NOT EXISTS (SELECT 1 FROM bandoche.assessments a WHERE a.measurement_id = m.measurement_id)
    ORDER BY m.measured_at, m.measurement_id
  LOOP
    -- 배치 시작 시각에 유효한 가장 새 기준을 쓴다.
    SELECT * INTO rule FROM bandoche.thresholds t
      WHERE t.equipment_id = item.equipment_id AND t.metric = item.metric AND t.method = item.method
        AND t.effective_from <= item.started_at
      ORDER BY t.effective_from DESC LIMIT 1;
    CONTINUE WHEN NOT FOUND;

    diff := CASE item.metric
      WHEN 'oxide_thickness_nm' THEN abs(item.value - rule.target) * 100 / rule.target
      WHEN 'furnace_temp_c' THEN abs(item.value - rule.target)
      ELSE item.value END;
    -- 경계값은 낮은 등급에 넣고, 결측은 판정 대기로 둔다.
    lvl := CASE WHEN diff IS NULL THEN 'pending' WHEN diff <= rule.normal_limit THEN 'normal'
      WHEN diff <= rule.warning_limit THEN 'warning' ELSE 'danger' END;
    alarm := NULL;
    IF lvl <> 'pending' THEN
      SELECT a.alarm_id INTO alarm FROM bandoche.alarms a
        WHERE a.equipment_id = item.equipment_id AND a.metric = item.metric AND a.method = item.method
          AND a.position IS NOT DISTINCT FROM item.position AND a.cleared_at IS NULL
        FOR UPDATE;
      IF lvl = 'normal' THEN
        UPDATE bandoche.alarms SET cleared_at = item.measured_at
          WHERE alarm_id = alarm AND opened_at <= item.measured_at;
      ELSIF alarm IS NULL THEN
        INSERT INTO bandoche.alarms (equipment_id, metric, method, position, opened_at)
          VALUES (item.equipment_id, item.metric, item.method, item.position, item.measured_at)
          RETURNING alarm_id INTO alarm;
      END IF;
    END IF;
    INSERT INTO bandoche.assessments (measurement_id, threshold_id, level, value, alarm_id)
      VALUES (item.measurement_id, rule.threshold_id, lvl, item.value, alarm);
  END LOOP;
END;
$$;

-- 배치 하나는 10분(시연용): 승온 1분, 산화 6분, 냉각 2분 30초, 검사.
-- 배치 번호에 따라 정상, 위치별 편차, 온도 이탈, 얇은 막을 되풀이한다.
CREATE OR REPLACE FUNCTION bandoche.tick_oxidation_samples(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog SET timezone = 'UTC' AS $$
DECLARE
  latest_slot timestamptz := date_bin('30 seconds', p_now, timestamptz 'epoch');
  first_slot timestamptz;
  last_slot timestamptz;
  ts timestamptz;
  start_at timestamptz;
  elapsed integer;
  batch_no bigint;
  scenario integer;
  furnace record;
  batch text;
  kind text;
  phase text;
  job bigint;
  temp numeric;
BEGIN
  SELECT next_at INTO STRICT first_slot FROM bandoche.oxidation_sample_clock WHERE singleton FOR UPDATE;
  IF first_slot > latest_slot THEN RETURN; END IF;
  first_slot := greatest(first_slot, latest_slot - interval '90 days' + interval '30 seconds');
  -- 긴 중단 뒤에도 한 번에 600시점까지만 순서대로 복구한다.
  last_slot := least(latest_slot, first_slot + 599 * interval '30 seconds');

  FOR ts IN SELECT t FROM generate_series(first_slot, last_slot, interval '30 seconds') t ORDER BY t LOOP
    start_at := date_bin('10 minutes', ts, timestamptz 'epoch');
    elapsed := extract(epoch FROM ts - start_at)::integer;
    batch_no := (extract(epoch FROM start_at) / 600)::bigint;

    FOR furnace IN SELECT * FROM (VALUES ('FUR-01', 0), ('FUR-02', 1)) AS f(id, idx) LOOP
      batch := 'OX10-' || furnace.id || '-' || to_char(start_at, 'YYYYMMDDHH24MI');
      kind := CASE WHEN (batch_no + furnace.idx) % 2 = 0 THEN 'dry' ELSE 'wet' END;
      scenario := ((batch_no + furnace.idx * 2) % 5)::integer;

      SELECT run_id INTO job FROM bandoche.process_runs WHERE batch_id = batch;
      IF NOT FOUND THEN
        INSERT INTO bandoche.process_runs (equipment_id, batch_id, method, started_at)
          VALUES (furnace.id, batch, kind, start_at) RETURNING run_id INTO job;
        INSERT INTO bandoche.run_wafers (run_id, wafer_id, lot_id, position)
          SELECT job, batch || '-' || p.no, 'OX10-LOT-' || to_char(start_at, 'YYYYMMDDHH24MI'), p.position
          FROM (VALUES ('inlet', '01'), ('middle', '13'), ('outlet', '25')) AS p(position, no);
      END IF;

      IF elapsed < 570 THEN
        phase := CASE WHEN elapsed < 60 THEN 'heat' WHEN elapsed < 420 THEN 'hold' ELSE 'cool' END;
        temp := CASE phase
            WHEN 'heat' THEN 600 + elapsed * 6
            WHEN 'hold' THEN 1000 + CASE WHEN scenario = 2 AND elapsed BETWEEN 180 AND 300 THEN 12 ELSE 0 END
            ELSE 1000 - (elapsed - 420) * 2 END
          + (abs(hashtext(batch || elapsed)::bigint) % 401 - 200) / 100.0;
        INSERT INTO bandoche.measurements
          (run_id, equipment_id, measured_at, stage, recovered, furnace_temp_c, elapsed_s, gas_flow_slm)
        VALUES (job, furnace.id, ts, phase, ts < latest_slot, round(temp, 1), elapsed,
          CASE WHEN phase = 'hold' THEN 5 + (abs(hashtext(batch || elapsed || 'g')::bigint) % 41 - 20) / 100.0 ELSE 0 END)
        ON CONFLICT DO NOTHING;
      ELSE
        INSERT INTO bandoche.measurements
          (run_id, equipment_id, measured_at, stage, recovered, wafer_id, oxide_thickness_nm)
        SELECT job, furnace.id, ts, 'oxide', ts < latest_slot, w.wafer_id,
          round((CASE kind WHEN 'dry' THEN 100 ELSE 500 END) * (1
            + CASE scenario
                WHEN 1 THEN 0.05 * CASE w.position WHEN 'inlet' THEN -1 WHEN 'outlet' THEN 1 ELSE 0 END
                WHEN 3 THEN -0.04 ELSE 0 END
            + (abs(hashtext(batch || w.position)::bigint) % 161 - 80) / 10000.0), 2)
        FROM bandoche.run_wafers w WHERE w.run_id = job
        ON CONFLICT DO NOTHING;
        INSERT INTO bandoche.measurements
          (run_id, equipment_id, measured_at, stage, recovered, nonuniformity_pct)
        SELECT job, furnace.id, ts, 'uniformity', ts < latest_slot,
          (max(oxide_thickness_nm) - min(oxide_thickness_nm)) * 100 / (2 * avg(oxide_thickness_nm))
        FROM bandoche.measurements WHERE run_id = job AND stage = 'oxide'
        HAVING count(*) = 3
        ON CONFLICT DO NOTHING;
        UPDATE bandoche.process_runs SET ended_at = ts WHERE run_id = job AND ended_at IS NULL;
      END IF;
    END LOOP;
  END LOOP;

  PERFORM bandoche.assess_oxidation(first_slot, last_slot);
  UPDATE bandoche.oxidation_sample_clock SET next_at = last_slot + interval '30 seconds' WHERE singleton;
END;
$$;

CREATE OR REPLACE FUNCTION bandoche.prune_oxidation_samples(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  cutoff timestamptz := p_now - interval '90 days';
  old_alarms bigint[];
BEGIN
  SELECT array_agg(DISTINCT a.alarm_id) INTO old_alarms
  FROM bandoche.process_runs r JOIN bandoche.measurements m USING (run_id)
  JOIN bandoche.assessments a USING (measurement_id)
  WHERE r.batch_id LIKE 'OX10-%' AND m.measured_at <= cutoff AND a.alarm_id IS NOT NULL;

  DELETE FROM bandoche.measurements m USING bandoche.process_runs r
  WHERE m.run_id = r.run_id AND r.batch_id LIKE 'OX10-%' AND m.measured_at <= cutoff;
  DELETE FROM bandoche.alarms l
  WHERE l.alarm_id = ANY(old_alarms) AND l.cleared_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM bandoche.assessments a WHERE a.alarm_id = l.alarm_id);
  DELETE FROM bandoche.run_wafers w USING bandoche.process_runs r
  WHERE w.run_id = r.run_id AND r.batch_id LIKE 'OX10-%' AND r.started_at <= cutoff
    AND NOT EXISTS (SELECT 1 FROM bandoche.measurements m WHERE m.run_id = r.run_id);
  DELETE FROM bandoche.process_runs r
  WHERE r.batch_id LIKE 'OX10-%' AND r.started_at <= cutoff
    AND NOT EXISTS (SELECT 1 FROM bandoche.run_wafers w WHERE w.run_id = r.run_id);
  DELETE FROM cron.job_run_details
  WHERE end_time <= p_now - interval '7 days' AND jobid IN (
    SELECT jobid FROM cron.job WHERE username = current_user
      AND jobname IN ('fabscope-oxidation-samples', 'fabscope-oxidation-prune'));
END;
$$;

-- #13. 앱 계정에는 테이블 쓰기 권한을 주지 않고, 아래 두 함수만 실행하게 한다.
CREATE OR REPLACE FUNCTION bandoche.save_oxidation_threshold(
  p_equipment text, p_metric text, p_method text, p_target numeric,
  p_normal numeric, p_warning numeric, p_by text, p_reason text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  next_version integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM bandoche.equipment WHERE equipment_id = p_equipment AND process = 'oxidation')
     OR p_metric NOT IN ('oxide_thickness_nm', 'furnace_temp_c', 'nonuniformity_pct')
     OR p_method NOT IN ('dry', 'wet')
     OR (p_metric = 'nonuniformity_pct') <> (p_target IS NULL)
     OR coalesce(btrim(p_by), '') = '' OR coalesce(btrim(p_reason), '') = ''
  THEN RAISE EXCEPTION 'invalid oxidation threshold'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext(p_equipment || p_metric || p_method));
  SELECT coalesce(max(version), 0) + 1 INTO next_version FROM bandoche.thresholds
    WHERE equipment_id = p_equipment AND metric = p_metric AND method = p_method;
  INSERT INTO bandoche.thresholds
    (equipment_id, metric, method, unit, limit_unit, target, normal_limit, warning_limit,
     version, effective_from, changed_by, reason)
  VALUES (p_equipment, p_metric, p_method,
    CASE p_metric WHEN 'oxide_thickness_nm' THEN 'nm' WHEN 'furnace_temp_c' THEN '°C' ELSE '%' END,
    CASE p_metric WHEN 'furnace_temp_c' THEN '°C' ELSE '%' END,
    p_target, p_normal, p_warning, next_version, clock_timestamp(), btrim(p_by), btrim(p_reason));
  RETURN next_version;
END;
$$;

CREATE OR REPLACE FUNCTION bandoche.save_oxidation_equipment(p_equipment text, p_name text, p_description text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF coalesce(btrim(p_name), '') = '' THEN RAISE EXCEPTION 'invalid equipment name'; END IF;
  UPDATE bandoche.equipment SET name = btrim(p_name), description = btrim(p_description)
    WHERE equipment_id = p_equipment AND process = 'oxidation';
  RETURN FOUND;
END;
$$;

REVOKE EXECUTE ON FUNCTION bandoche.assess_oxidation(timestamptz, timestamptz),
  bandoche.tick_oxidation_samples(timestamptz), bandoche.prune_oxidation_samples(timestamptz),
  bandoche.save_oxidation_threshold(text, text, text, numeric, numeric, numeric, text, text),
  bandoche.save_oxidation_equipment(text, text, text)
  FROM PUBLIC, anon, authenticated;
DO $$
DECLARE reader text;
BEGIN
  FOR reader IN SELECT rolname FROM pg_roles WHERE rolname IN ('fabscope_dashboard', 'bandoche_app') LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION bandoche.save_oxidation_threshold(text,text,text,numeric,numeric,numeric,text,text), bandoche.save_oxidation_equipment(text,text,text) TO %I', reader);
  END LOOP;
END $$;

SELECT bandoche.tick_oxidation_samples();
SELECT cron.schedule('fabscope-oxidation-samples', '30 seconds', 'SELECT bandoche.tick_oxidation_samples()');
SELECT cron.schedule('fabscope-oxidation-prune', '20 18 * * *', 'SELECT bandoche.prune_oxidation_samples()');
COMMIT;
