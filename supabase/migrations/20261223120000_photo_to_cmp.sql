-- #22 (포토·식각·증착·CMP). 20261223110000, 110500 다음에 실행한다. 다시 실행해도 된다.
-- 산화를 통과한 LOT를 같은 ID와 웨이퍼로 받아 네 공정을 차례로 진행한다. 수치는 가상 시연용이다.
BEGIN;
SET LOCAL search_path = pg_catalog;

INSERT INTO bandoche.processes (process, name) VALUES
  ('photo', '포토'), ('etch', '식각'), ('deposition', '증착'), ('cmp', 'CMP')
ON CONFLICT DO NOTHING;
INSERT INTO bandoche.equipment (equipment_id, process, name) VALUES
  ('PHO-01', 'photo', '노광기'), ('ETC-01', 'etch', '식각기'),
  ('DEP-01', 'deposition', '증착기'), ('CMP-01', 'cmp', 'CMP 연마기')
ON CONFLICT DO NOTHING;

-- CMP 압력은 기존 polish_pressure_kpa 열을 함께 쓴다.
ALTER TABLE bandoche.measurements
  ADD COLUMN IF NOT EXISTS exposure_mj_cm2 real,
  ADD COLUMN IF NOT EXISTS cd_nm numeric,
  ADD COLUMN IF NOT EXISTS rf_power_w real,
  ADD COLUMN IF NOT EXISTS etch_depth_nm numeric,
  ADD COLUMN IF NOT EXISTS chamber_temp_c real,
  ADD COLUMN IF NOT EXISTS film_thickness_nm numeric,
  ADD COLUMN IF NOT EXISTS remaining_thickness_nm numeric;
ALTER TABLE bandoche.measurements DROP CONSTRAINT IF EXISTS measurements_stage_check;
ALTER TABLE bandoche.measurements ADD CONSTRAINT measurements_stage_check CHECK (stage IN
  ('cut','polish','inspect','heat','hold','cool','oxide','uniformity','expose','etch','deposit','cmp','measure'));
-- LOT 대표 검사는 작업마다 한 번이다.
CREATE UNIQUE INDEX IF NOT EXISTS lot_measure_once ON bandoche.measurements (run_id) WHERE stage = 'measure';
-- 30초 작업과 LOT 조회가 90일치 기록을 매번 훑지 않게 한다. 웨이퍼·산화 LOT 조회도 함께 쓴다.
CREATE INDEX IF NOT EXISTS measurement_run ON bandoche.measurements (run_id);
CREATE INDEX IF NOT EXISTS run_by_equipment ON bandoche.process_runs (equipment_id, started_at DESC);

INSERT INTO bandoche.thresholds
  (equipment_id, metric, unit, limit_unit, target, normal_limit, warning_limit,
   version, effective_from, changed_by, reason)
VALUES
  ('PHO-01', 'cd_nm', 'nm', 'nm', 90, 4, 8, 1, 'epoch', '초기 설정', '시연용 초기 기준 (#22)'),
  ('ETC-01', 'etch_depth_nm', 'nm', 'nm', 300, 10, 20, 1, 'epoch', '초기 설정', '시연용 초기 기준 (#22)'),
  ('DEP-01', 'film_thickness_nm', 'nm', 'nm', 500, 15, 30, 1, 'epoch', '초기 설정', '시연용 초기 기준 (#22)'),
  ('CMP-01', 'remaining_thickness_nm', 'nm', 'nm', 400, 15, 30, 1, 'epoch', '초기 설정', '시연용 초기 기준 (#22)')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS bandoche.lot_flow_clock (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  next_at timestamptz NOT NULL
);
ALTER TABLE bandoche.lot_flow_clock ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON bandoche.lot_flow_clock FROM PUBLIC, anon, authenticated;
INSERT INTO bandoche.lot_flow_clock (next_at)
VALUES (date_bin('30 seconds', now() - interval '2 hours', timestamptz 'epoch'))
ON CONFLICT DO NOTHING;

-- 대표 검사를 작업 시작 시각의 기준으로 판정하고 알람을 발생·해제한다.
CREATE OR REPLACE FUNCTION bandoche.assess_lot_measure(p_measurement bigint, p_metric text, p_value numeric)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  item record;
  rule bandoche.thresholds%ROWTYPE;
  verdict text;
  active_id bigint;
BEGIN
  SELECT m.equipment_id, m.measured_at, r.started_at INTO STRICT item
  FROM bandoche.measurements m JOIN bandoche.process_runs r USING (run_id) WHERE m.measurement_id = p_measurement;
  SELECT * INTO rule FROM bandoche.thresholds t
  WHERE t.equipment_id = item.equipment_id AND t.metric = p_metric AND t.method IS NULL
    AND t.effective_from <= item.started_at
  ORDER BY t.effective_from DESC LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;

  verdict := CASE WHEN p_value IS NULL THEN 'pending'
    WHEN abs(p_value - rule.target) <= rule.normal_limit THEN 'normal'
    WHEN abs(p_value - rule.target) <= rule.warning_limit THEN 'warning' ELSE 'danger' END;
  IF verdict <> 'pending' THEN
    SELECT a.alarm_id INTO active_id FROM bandoche.alarms a
    WHERE a.equipment_id = item.equipment_id AND a.metric = p_metric AND a.cleared_at IS NULL FOR UPDATE;
    IF verdict = 'normal' THEN
      UPDATE bandoche.alarms SET cleared_at = item.measured_at
      WHERE alarm_id = active_id AND opened_at <= item.measured_at;
      active_id := NULL;
    ELSIF active_id IS NULL THEN
      INSERT INTO bandoche.alarms (equipment_id, metric, opened_at)
      VALUES (item.equipment_id, p_metric, item.measured_at) RETURNING alarm_id INTO active_id;
    END IF;
  END IF;
  INSERT INTO bandoche.assessments (measurement_id, threshold_id, level, value, alarm_id)
  VALUES (p_measurement, rule.threshold_id, verdict, p_value, active_id) ON CONFLICT DO NOTHING;
END;
$$;

-- 공정마다 5분(시연용): 30초 간격 장비 조건 9번, 마지막에 LOT 대표 검사 1번.
CREATE OR REPLACE FUNCTION bandoche.tick_lot_flow(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog SET timezone = 'UTC' AS $$
DECLARE
  latest_slot timestamptz := date_bin('30 seconds', p_now, timestamptz 'epoch');
  first_slot timestamptz;
  last_slot timestamptz;
  ts timestamptz;
  step record;
  job record;
  elapsed integer;
  lot_no bigint;
  failing boolean;
  observed numeric;
  measured bigint;
BEGIN
  SELECT next_at INTO STRICT first_slot FROM bandoche.lot_flow_clock WHERE singleton FOR UPDATE;
  first_slot := greatest(first_slot, latest_slot - interval '90 days' + interval '30 seconds');
  -- 산화 생성기가 복구 중이면 그 시점까지만 따라간다. 한 번에 최대 600시점이다.
  SELECT least(latest_slot, first_slot + 599 * interval '30 seconds', o.next_at - interval '30 seconds')
  INTO STRICT last_slot FROM bandoche.oxidation_sample_clock o WHERE o.singleton;
  IF first_slot > last_slot THEN RETURN; END IF;

  FOR ts IN SELECT t FROM generate_series(first_slot, last_slot, interval '30 seconds') t ORDER BY t LOOP
    -- 중지 시나리오에서는 장비 조건이 먼저 drift만큼 벗어나고 검사값이 miss만큼 어긋난다.
    FOR step IN SELECT * FROM (VALUES
      (3, 'photo', 'oxidation', 'PHO-01', 'expose', 'cd_nm', 30, 4.5, 90, -12, 2),
      (4, 'etch', 'photo', 'ETC-01', 'etch', 'etch_depth_nm', 500, -60, 300, -28, 6),
      (5, 'deposition', 'etch', 'DEP-01', 'deposit', 'film_thickness_nm', 400, -18, 500, -42, 9),
      (6, 'cmp', 'deposition', 'CMP-01', 'cmp', 'remaining_thickness_nm', 20, 4, 400, -42, 9)
    ) AS s(no, process, before, machine, phase, metric, base, drift, goal, miss, noise) ORDER BY no LOOP
      SELECT r.run_id, r.lot_id, r.started_at INTO job FROM bandoche.process_runs r
      WHERE r.equipment_id = step.machine AND r.ended_at IS NULL AND r.started_at <= ts
        AND r.lot_id ~ '^WF6-\d{12}$'
      ORDER BY r.started_at LIMIT 1;

      IF NOT FOUND THEN
        -- 설비가 비면 앞 공정을 통과한 LOT 중 가장 오래 기다린 하나를 받는다.
        -- 위험이나 판정 대기가 하나라도 있거나 마지막 검사가 판정되지 않은 LOT는 받지 않는다.
        SELECT r.run_id AS source_run, w.lot_id INTO job
        FROM bandoche.process_runs r
        JOIN bandoche.equipment e ON e.equipment_id = r.equipment_id AND e.process = step.before
        CROSS JOIN LATERAL (SELECT min(x.lot_id) AS lot_id FROM bandoche.run_wafers x WHERE x.run_id = r.run_id) w
        WHERE r.ended_at < ts AND r.started_at >= ts - interval '6 hours' AND w.lot_id ~ '^WF6-\d{12}$'
          AND EXISTS (SELECT 1 FROM bandoche.measurements m JOIN bandoche.assessments a USING (measurement_id)
                      WHERE m.run_id = r.run_id AND m.stage IN ('uniformity', 'measure'))
          AND NOT EXISTS (SELECT 1 FROM bandoche.measurements m JOIN bandoche.assessments a USING (measurement_id)
                          WHERE m.run_id = r.run_id AND a.level IN ('danger', 'pending'))
          AND NOT EXISTS (SELECT 1 FROM bandoche.process_runs d
                          WHERE d.equipment_id = step.machine AND d.lot_id = w.lot_id)
        ORDER BY r.ended_at, w.lot_id LIMIT 1;
        CONTINUE WHEN NOT FOUND;
        INSERT INTO bandoche.process_runs (equipment_id, lot_id, started_at)
          VALUES (step.machine, job.lot_id, ts);
        INSERT INTO bandoche.run_wafers (run_id, wafer_id, lot_id)
          SELECT n.run_id, w.wafer_id, w.lot_id
          FROM bandoche.run_wafers w, bandoche.process_runs n
          WHERE w.run_id = job.source_run
            AND n.equipment_id = step.machine AND n.lot_id = job.lot_id AND n.started_at = ts;
        SELECT r.run_id, r.lot_id, r.started_at INTO job FROM bandoche.process_runs r
          WHERE r.equipment_id = step.machine AND r.lot_id = job.lot_id AND r.started_at = ts;
      END IF;

      elapsed := extract(epoch FROM ts - job.started_at)::integer;
      -- 산화까지 통과하는 LOT 중 절반은 끝까지 통과하고, 절반은 포토→식각→증착→CMP 순서로 돌아가며 중지된다.
      lot_no := floor(extract(epoch FROM to_timestamp(right(job.lot_id, 12), 'YYYYMMDDHH24MI')) / 1800)::bigint;
      failing := lot_no % 5 = 3 AND (lot_no / 5) % 4 + 3 = step.no;

      IF elapsed < 270 THEN
        observed := round(step.base * (1 + (abs(hashtext(job.lot_id || step.machine || elapsed)::bigint) % 21 - 10) / 1000.0)
          + CASE WHEN failing AND elapsed >= 120 THEN step.drift ELSE 0 END, 1);
        INSERT INTO bandoche.measurements (run_id, equipment_id, measured_at, stage, recovered, elapsed_s,
          exposure_mj_cm2, rf_power_w, chamber_temp_c, polish_pressure_kpa)
        VALUES (job.run_id, step.machine, ts, step.phase, ts < latest_slot, elapsed,
          CASE WHEN step.process = 'photo' THEN observed END, CASE WHEN step.process = 'etch' THEN observed END,
          CASE WHEN step.process = 'deposition' THEN observed END, CASE WHEN step.process = 'cmp' THEN observed END)
        ON CONFLICT DO NOTHING;
      ELSE
        observed := round(step.goal + step.noise * (abs(hashtext(job.lot_id || step.metric)::bigint) % 201 - 100) / 100.0
          + CASE WHEN failing THEN step.miss ELSE 0 END, 1);
        INSERT INTO bandoche.measurements (run_id, equipment_id, measured_at, stage, recovered,
          cd_nm, etch_depth_nm, film_thickness_nm, remaining_thickness_nm)
        VALUES (job.run_id, step.machine, ts, 'measure', ts < latest_slot,
          CASE WHEN step.process = 'photo' THEN observed END, CASE WHEN step.process = 'etch' THEN observed END,
          CASE WHEN step.process = 'deposition' THEN observed END, CASE WHEN step.process = 'cmp' THEN observed END)
        ON CONFLICT DO NOTHING RETURNING measurement_id INTO measured;
        IF FOUND THEN PERFORM bandoche.assess_lot_measure(measured, step.metric, observed); END IF;
        UPDATE bandoche.process_runs SET ended_at = ts WHERE run_id = job.run_id;
      END IF;
    END LOOP;
  END LOOP;
  UPDATE bandoche.lot_flow_clock SET next_at = last_slot + interval '30 seconds' WHERE singleton;
END;
$$;

-- 90일 지난 WF6- 작업은 기존 prune_wafer_samples가 공정 구분 없이 정리한다. 여기서는 실행 기록만 지운다.
CREATE OR REPLACE FUNCTION bandoche.prune_lot_flow_log(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path = pg_catalog AS $$
  DELETE FROM cron.job_run_details
  WHERE end_time <= p_now - interval '7 days' AND jobid IN (
    SELECT jobid FROM cron.job WHERE username = current_user
      AND jobname IN ('fabscope-lot-flow', 'fabscope-lot-flow-cleanup'));
$$;

REVOKE EXECUTE ON FUNCTION bandoche.assess_lot_measure(bigint, text, numeric),
  bandoche.tick_lot_flow(timestamptz), bandoche.prune_lot_flow_log(timestamptz)
  FROM PUBLIC, anon, authenticated;
SELECT bandoche.tick_lot_flow();
SELECT cron.schedule('fabscope-lot-flow', '30 seconds', 'SELECT bandoche.tick_lot_flow()');
SELECT cron.schedule('fabscope-lot-flow-cleanup', '30 18 * * *', 'SELECT bandoche.prune_lot_flow_log()');
COMMIT;
