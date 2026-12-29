-- #37, #39. Apply after the Korean LOT ID migration. Values and timing are for the demo.
BEGIN;
SET LOCAL search_path = pg_catalog;

ALTER TABLE bandoche.process_runs
  ADD COLUMN IF NOT EXISTS layer_no smallint,
  ADD COLUMN IF NOT EXISTS total_layers smallint;
ALTER TABLE bandoche.process_runs DROP CONSTRAINT IF EXISTS process_run_layer_valid;
ALTER TABLE bandoche.process_runs ADD CONSTRAINT process_run_layer_valid CHECK (
  (layer_no IS NULL AND total_layers IS NULL) OR
  (layer_no IS NOT NULL AND total_layers IS NOT NULL AND layer_no BETWEEN 1 AND total_layers)
);
CREATE UNIQUE INDEX IF NOT EXISTS layered_run_once
  ON bandoche.process_runs (equipment_id, lot_id, layer_no) WHERE layer_no IS NOT NULL;
CREATE INDEX IF NOT EXISTS run_by_lot ON bandoche.process_runs (lot_id, started_at);

ALTER TABLE bandoche.measurements
  ADD COLUMN IF NOT EXISTS copper_current_a real,
  ADD COLUMN IF NOT EXISTS barrier_thickness_nm numeric CHECK (barrier_thickness_nm >= 0),
  ADD COLUMN IF NOT EXISTS wiring_resistance_ohm numeric CHECK (wiring_resistance_ohm >= 0),
  ADD COLUMN IF NOT EXISTS open_count integer CHECK (open_count >= 0),
  ADD COLUMN IF NOT EXISTS short_count integer CHECK (short_count >= 0);
ALTER TABLE bandoche.measurements DROP CONSTRAINT IF EXISTS measurements_stage_check;
ALTER TABLE bandoche.measurements ADD CONSTRAINT measurements_stage_check CHECK (stage IN
  ('cut','polish','inspect','heat','hold','cool','oxide','uniformity','expose','etch','deposit','fill','cmp','measure'));

INSERT INTO bandoche.processes (process, name) VALUES ('metal', '금속 배선') ON CONFLICT DO NOTHING;
INSERT INTO bandoche.equipment (equipment_id, process, name) VALUES
  ('CU-01', 'metal', '구리 채움 설비'), ('MET-01', 'metal', '배선 검사기')
ON CONFLICT DO NOTHING;
INSERT INTO bandoche.thresholds
  (equipment_id, metric, unit, limit_unit, target, normal_limit, warning_limit,
   version, effective_from, changed_by, reason)
VALUES
  ('DEP-01', 'barrier_thickness_nm', 'nm', 'nm', 3, 0.5, 1, 1, 'epoch', '초기 설정', '배리어 시연 기준 (#37)'),
  ('MET-01', 'wiring_resistance_ohm', 'Ω', 'Ω', 10, 2, 4, 1, 'epoch', '초기 설정', '시연용 (#37)'),
  ('MET-01', 'open_count', '건', '건', NULL, 0, 0.5, 1, 'epoch', '초기 설정', '1건 이상 위험 (#37)'),
  ('MET-01', 'short_count', '건', '건', NULL, 0, 0.5, 1, 'epoch', '초기 설정', '1건 이상 위험 (#37)')
ON CONFLICT DO NOTHING;

-- Existing, even in-flight, lots retain their original route. Persist the cutover on retry.
CREATE TABLE IF NOT EXISTS bandoche.metal_flow_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  first_lot_at timestamptz NOT NULL
);
ALTER TABLE bandoche.metal_flow_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON bandoche.metal_flow_config FROM PUBLIC, anon, authenticated;
INSERT INTO bandoche.metal_flow_config (first_lot_at)
VALUES (date_bin('30 minutes', now(), timestamptz 'epoch') + interval '30 minutes')
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION bandoche.assess_lot_measure(p_measurement bigint, p_metric text, p_value numeric)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  item record;
  rule bandoche.thresholds%ROWTYPE;
  verdict text;
  target_value numeric;
  active_id bigint;
BEGIN
  SELECT m.equipment_id, m.measured_at, r.started_at INTO STRICT item
  FROM bandoche.measurements m JOIN bandoche.process_runs r USING (run_id) WHERE m.measurement_id = p_measurement;
  SELECT * INTO rule FROM bandoche.thresholds t
  WHERE t.equipment_id = item.equipment_id AND t.metric = p_metric AND t.method IS NULL
    AND t.effective_from <= item.started_at
  ORDER BY t.effective_from DESC LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;

  target_value := CASE WHEN p_metric IN ('open_count','short_count') THEN 0 ELSE rule.target END;
  verdict := CASE WHEN p_value IS NULL THEN 'pending'
    WHEN abs(p_value - target_value) <= rule.normal_limit THEN 'normal'
    WHEN abs(p_value - target_value) <= rule.warning_limit THEN 'warning' ELSE 'danger' END;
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

CREATE OR REPLACE FUNCTION bandoche.tick_lot_flow(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog SET timezone = 'UTC' AS $$
DECLARE
  latest_slot timestamptz := date_bin('30 seconds', p_now, timestamptz 'epoch');
  first_slot timestamptz;
  last_slot timestamptz;
  first_layered_lot timestamptz;
  ts timestamptz;
  step record;
  job record;
  elapsed integer;
  lot_no bigint;
  failing boolean;
  open_defects integer;
  short_defects integer;
  observed numeric;
  inspection_metric text;
  measured bigint;
BEGIN
  SELECT next_at INTO STRICT first_slot FROM bandoche.lot_flow_clock WHERE singleton FOR UPDATE;
  SELECT first_lot_at INTO STRICT first_layered_lot FROM bandoche.metal_flow_config WHERE singleton;
  first_slot := greatest(first_slot, latest_slot - interval '90 days' + interval '30 seconds');
  SELECT least(latest_slot, first_slot + 599 * interval '30 seconds', o.next_at - interval '30 seconds')
  INTO STRICT last_slot FROM bandoche.oxidation_sample_clock o WHERE o.singleton;
  IF first_slot > last_slot THEN RETURN; END IF;

  FOR ts IN SELECT t FROM generate_series(first_slot, last_slot, interval '30 seconds') t ORDER BY t LOOP
    FOR step IN SELECT * FROM (VALUES
      (3, 'photo', 'oxidation', 'PHO-01', 'expose', 'cd_nm', 30, 4.5, 90, -12, 2),
      (4, 'etch', 'photo', 'ETC-01', 'etch', 'etch_depth_nm', 500, -60, 300, -28, 6),
      (5, 'deposition', 'etch', 'DEP-01', 'deposit', 'film_thickness_nm', 400, -18, 500, -42, 9),
      (0, 'fill', 'deposition', 'CU-01', 'fill', NULL::text, 12, -4, 12, 0, 0.5),
      (6, 'cmp', 'metal', 'CMP-01', 'cmp', 'remaining_thickness_nm', 20, 4, 400, -42, 9),
      (0, 'metal', 'cmp', 'MET-01', 'measure', 'wiring_resistance_ohm', 0, 0, 10, 0, 1)
    ) AS s(no, process, predecessor, machine, phase, metric, base, drift, goal, miss, noise) LOOP
      SELECT r.run_id, r.lot_id, r.started_at, r.layer_no INTO job
      FROM bandoche.process_runs r
      WHERE r.equipment_id = step.machine AND r.ended_at IS NULL AND r.started_at <= ts
        AND r.lot_id ~ '^WF6-\d{12}$'
      ORDER BY r.started_at LIMIT 1;

      IF NOT FOUND THEN
        SELECT r.run_id AS source_run, w.lot_id, route.layer_no, route.total_layers
        INTO job
        FROM bandoche.process_runs r
        JOIN bandoche.equipment e USING (equipment_id)
        CROSS JOIN LATERAL (
          SELECT coalesce(r.lot_id, (SELECT min(x.lot_id) FROM bandoche.run_wafers x WHERE x.run_id = r.run_id)) AS lot_id
        ) w
        CROSS JOIN LATERAL (
          SELECT CASE WHEN step.process = 'photo' AND e.process = 'oxidation'
            THEN (SELECT min(src.started_at) FROM bandoche.process_runs src WHERE src.lot_id = w.lot_id) >= first_layered_lot
            ELSE false END AS enter_layered_route
        ) cohort
        CROSS JOIN LATERAL (
          SELECT CASE WHEN cohort.enter_layered_route THEN 1
                      WHEN step.process = 'photo' THEN r.layer_no + 1 ELSE r.layer_no END AS layer_no,
                 CASE WHEN cohort.enter_layered_route THEN 3 ELSE r.total_layers END AS total_layers
        ) route
        WHERE r.ended_at < ts AND r.started_at >= ts - interval '6 hours' AND w.lot_id ~ '^WF6-\d{12}$'
          AND CASE step.process
            WHEN 'photo' THEN e.process = 'oxidation' OR
              (r.equipment_id = 'MET-01' AND r.layer_no < r.total_layers)
            WHEN 'fill' THEN e.process = 'deposition' AND r.layer_no IS NOT NULL
            WHEN 'cmp' THEN (e.process = 'deposition' AND r.layer_no IS NULL) OR r.equipment_id = 'CU-01'
            WHEN 'metal' THEN e.process = 'cmp' AND r.layer_no IS NOT NULL
            ELSE e.process = step.predecessor END
          AND EXISTS (
            SELECT 1 FROM bandoche.measurements m LEFT JOIN bandoche.assessments a USING (measurement_id)
            WHERE m.run_id = r.run_id AND m.stage IN ('uniformity', 'measure')
              AND (a.level IN ('normal', 'warning') OR r.equipment_id = 'CU-01')
          )
          AND NOT EXISTS (
            SELECT 1 FROM bandoche.measurements m JOIN bandoche.assessments a USING (measurement_id)
            WHERE m.run_id = r.run_id AND a.level IN ('danger', 'pending')
          )
          AND NOT EXISTS (
            SELECT 1 FROM bandoche.process_runs d WHERE d.equipment_id = step.machine AND d.lot_id = w.lot_id
              AND d.layer_no IS NOT DISTINCT FROM route.layer_no
          )
        ORDER BY r.ended_at, w.lot_id LIMIT 1;
        CONTINUE WHEN NOT FOUND;

        INSERT INTO bandoche.process_runs (equipment_id, lot_id, started_at, layer_no, total_layers)
        VALUES (step.machine, job.lot_id, ts, job.layer_no, job.total_layers)
        RETURNING run_id INTO measured;
        INSERT INTO bandoche.run_wafers (run_id, wafer_id, lot_id)
        SELECT measured, w.wafer_id, w.lot_id FROM bandoche.run_wafers w WHERE w.run_id = job.source_run;
        SELECT r.run_id, r.lot_id, r.started_at, r.layer_no INTO job
        FROM bandoche.process_runs r WHERE r.run_id = measured;
      END IF;

      elapsed := extract(epoch FROM ts - job.started_at)::integer;
      SELECT floor(extract(epoch FROM min(r.started_at)) / 1800)::bigint INTO lot_no
      FROM bandoche.process_runs r WHERE r.lot_id = job.lot_id;
      failing := coalesce(job.layer_no, 1) = 1 AND lot_no % 5 = 3 AND (lot_no / 5) % 4 + 3 = step.no;
      open_defects := CASE WHEN job.layer_no = 2 AND (lot_no / 5) % 3 = 0 THEN 1 ELSE 0 END;
      short_defects := CASE WHEN job.layer_no = 3 AND (lot_no / 5) % 7 = 1 THEN 1 ELSE 0 END;

      IF elapsed < 270 THEN
        CONTINUE WHEN step.process = 'metal';
        observed := round(step.base * (1 + (abs(hashtext(job.lot_id || step.machine || elapsed ||
          coalesce(job.layer_no::text, ''))::bigint) % 21 - 10) / 1000.0)
          + CASE WHEN failing AND elapsed >= 120 THEN step.drift
                 WHEN step.process = 'fill' AND open_defects > 0 AND elapsed >= 120 THEN step.drift ELSE 0 END, 1);
        INSERT INTO bandoche.measurements (run_id, equipment_id, measured_at, stage, recovered, elapsed_s,
          exposure_mj_cm2, rf_power_w, chamber_temp_c, polish_pressure_kpa, copper_current_a)
        VALUES (job.run_id, step.machine, ts, step.phase, ts < latest_slot, elapsed,
          CASE WHEN step.process = 'photo' THEN observed END, CASE WHEN step.process = 'etch' THEN observed END,
          CASE WHEN step.process = 'deposition' THEN observed END, CASE WHEN step.process = 'cmp' THEN observed END,
          CASE WHEN step.process = 'fill' THEN observed END)
        ON CONFLICT DO NOTHING;
      ELSE
        inspection_metric := CASE WHEN step.process = 'deposition' AND job.layer_no IS NOT NULL
                                  THEN 'barrier_thickness_nm' ELSE step.metric END;
        IF inspection_metric = 'barrier_thickness_nm' THEN
          observed := round(3 + (abs(hashtext(job.lot_id || job.layer_no)::bigint) % 61 - 30) / 100.0
                            - CASE WHEN failing THEN 1.5 ELSE 0 END, 2);
        ELSE
          observed := round(step.goal + step.noise * (abs(hashtext(job.lot_id || coalesce(step.metric, step.process) ||
            coalesce(job.layer_no::text, ''))::bigint) % 201 - 100) / 100.0
            + CASE WHEN failing THEN step.miss ELSE 0 END, 1);
        END IF;
        INSERT INTO bandoche.measurements (run_id, equipment_id, measured_at, stage, recovered,
          cd_nm, etch_depth_nm, film_thickness_nm, remaining_thickness_nm, barrier_thickness_nm,
          wiring_resistance_ohm, open_count, short_count)
        VALUES (job.run_id, step.machine, ts, 'measure', ts < latest_slot,
          CASE WHEN step.process = 'photo' THEN observed END, CASE WHEN step.process = 'etch' THEN observed END,
          CASE WHEN inspection_metric = 'film_thickness_nm' THEN observed END, CASE WHEN step.process = 'cmp' THEN observed END,
          CASE WHEN inspection_metric = 'barrier_thickness_nm' THEN observed END,
          CASE WHEN step.process = 'metal' THEN observed END, CASE WHEN step.process = 'metal' THEN open_defects END,
          CASE WHEN step.process = 'metal' THEN short_defects END)
        ON CONFLICT DO NOTHING RETURNING measurement_id INTO measured;
        IF FOUND AND inspection_metric IS NOT NULL THEN
          PERFORM bandoche.assess_lot_measure(measured, inspection_metric, observed);
          IF step.process = 'metal' THEN
            PERFORM bandoche.assess_lot_measure(measured, 'open_count', open_defects);
            PERFORM bandoche.assess_lot_measure(measured, 'short_count', short_defects);
          END IF;
        END IF;
        UPDATE bandoche.process_runs SET ended_at = ts WHERE run_id = job.run_id AND ended_at IS NULL;
      END IF;
    END LOOP;
  END LOOP;
  UPDATE bandoche.lot_flow_clock SET next_at = last_slot + interval '30 seconds' WHERE singleton;
END;
$$;

REVOKE EXECUTE ON FUNCTION bandoche.assess_lot_measure(bigint,text,numeric), bandoche.tick_lot_flow(timestamptz)
FROM PUBLIC, anon, authenticated;
COMMIT;
