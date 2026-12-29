-- #38 이온주입. 20261229090252 다음에 실행한다. 다시 실행해도 된다. 수치는 가상 시연용이다.
-- 산화와 1층 포토 사이에 LOT마다 한 번 진행한다. 이미 시작한 LOT는 이온주입 없이 기존 경로로 끝낸다.
BEGIN;
SET LOCAL search_path = pg_catalog;

ALTER TABLE bandoche.measurements
  ADD COLUMN IF NOT EXISTS implant_dose_e15_cm2 real,
  ADD COLUMN IF NOT EXISTS implant_energy_kev real,
  ADD COLUMN IF NOT EXISTS sheet_resistance_ohm_sq numeric CHECK (sheet_resistance_ohm_sq >= 0),
  ADD COLUMN IF NOT EXISTS implant_depth_nm numeric CHECK (implant_depth_nm >= 0);
ALTER TABLE bandoche.measurements DROP CONSTRAINT IF EXISTS measurements_stage_check;
ALTER TABLE bandoche.measurements ADD CONSTRAINT measurements_stage_check CHECK (stage IN
  ('cut','polish','inspect','heat','hold','cool','oxide','uniformity','implant','expose','etch','deposit','fill','cmp','measure'));

INSERT INTO bandoche.processes (process, name) VALUES ('implant', '이온주입') ON CONFLICT DO NOTHING;
INSERT INTO bandoche.equipment (equipment_id, process, name) VALUES ('IMP-01', 'implant', '이온 주입기')
ON CONFLICT DO NOTHING;
INSERT INTO bandoche.thresholds
  (equipment_id, metric, unit, limit_unit, target, normal_limit, warning_limit,
   version, effective_from, changed_by, reason)
VALUES
  ('IMP-01', 'sheet_resistance_ohm_sq', 'Ω/sq', 'Ω/sq', 100, 5, 10, 1, 'epoch', '초기 설정', '시연용 초기 기준 (#38)'),
  ('IMP-01', 'implant_depth_nm', 'nm', 'nm', 100, 5, 10, 1, 'epoch', '초기 설정', '시연용 초기 기준 (#38)')
ON CONFLICT DO NOTHING;

-- 다음 30분 구간부터 시작하는 LOT가 대상이다. 다시 실행해도 시작 시각은 바뀌지 않는다.
CREATE TABLE IF NOT EXISTS bandoche.implant_flow_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  first_lot_at timestamptz NOT NULL
);
ALTER TABLE bandoche.implant_flow_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON bandoche.implant_flow_config FROM PUBLIC, anon, authenticated;
INSERT INTO bandoche.implant_flow_config (first_lot_at)
VALUES (date_bin('30 minutes', now(), timestamptz 'epoch') + interval '30 minutes')
ON CONFLICT DO NOTHING;

-- 금속 배선(#37, #39)의 함수에 이온주입 단계만 더했다.
CREATE OR REPLACE FUNCTION bandoche.tick_lot_flow(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog SET timezone = 'UTC' AS $$
DECLARE
  latest_slot timestamptz := date_bin('30 seconds', p_now, timestamptz 'epoch');
  first_slot timestamptz;
  last_slot timestamptz;
  first_layered_lot timestamptz;
  first_implant_lot timestamptz;
  lot_start timestamptz;
  ts timestamptz;
  step record;
  job record;
  elapsed integer;
  lot_no bigint;
  failing boolean;
  low_energy boolean;
  energy numeric;
  depth numeric;
  open_defects integer;
  short_defects integer;
  observed numeric;
  inspection_metric text;
  measured bigint;
BEGIN
  SELECT next_at INTO STRICT first_slot FROM bandoche.lot_flow_clock WHERE singleton FOR UPDATE;
  SELECT first_lot_at INTO STRICT first_layered_lot FROM bandoche.metal_flow_config WHERE singleton;
  SELECT first_lot_at INTO STRICT first_implant_lot FROM bandoche.implant_flow_config WHERE singleton;
  first_slot := greatest(first_slot, latest_slot - interval '90 days' + interval '30 seconds');
  SELECT least(latest_slot, first_slot + 599 * interval '30 seconds', o.next_at - interval '30 seconds')
  INTO STRICT last_slot FROM bandoche.oxidation_sample_clock o WHERE o.singleton;
  IF first_slot > last_slot THEN RETURN; END IF;

  FOR ts IN SELECT t FROM generate_series(first_slot, last_slot, interval '30 seconds') t ORDER BY t LOOP
    FOR step IN SELECT * FROM (VALUES
      (2, 'implant', 'oxidation', 'IMP-01', 'implant', 'sheet_resistance_ohm_sq', 1, -0.15, 100, 17.6, 2.5),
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
        SELECT r.run_id AS source_run, w.lot_id,
          CASE WHEN step.process = 'photo' AND origin.started_at >= first_layered_lot THEN coalesce(r.layer_no + 1, 1)
               ELSE r.layer_no END AS layer_no,
          CASE WHEN step.process = 'photo' AND origin.started_at >= first_layered_lot THEN coalesce(r.total_layers, 3)
               ELSE r.total_layers END AS total_layers
        INTO job
        FROM bandoche.process_runs r
        JOIN bandoche.equipment e USING (equipment_id)
        CROSS JOIN LATERAL (SELECT min(x.lot_id) AS lot_id FROM bandoche.run_wafers x WHERE x.run_id = r.run_id) w
        CROSS JOIN LATERAL (SELECT min(src.started_at) AS started_at FROM bandoche.process_runs src WHERE src.lot_id = w.lot_id) origin
        WHERE r.ended_at < ts AND r.started_at >= ts - interval '6 hours' AND w.lot_id ~ '^WF6-\d{12}$'
          AND CASE step.process
            WHEN 'implant' THEN e.process = 'oxidation' AND origin.started_at >= first_implant_lot
            WHEN 'photo' THEN (e.process = 'oxidation' AND origin.started_at < first_implant_lot) OR e.process = 'implant' OR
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
              AND d.layer_no IS NOT DISTINCT FROM
                (CASE WHEN step.process = 'photo' AND origin.started_at >= first_layered_lot THEN coalesce(r.layer_no + 1, 1)
                      ELSE r.layer_no END)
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
      SELECT min(r.started_at) INTO lot_start FROM bandoche.process_runs r WHERE r.lot_id = job.lot_id;
      lot_no := floor(extract(epoch FROM lot_start) / 1800)::bigint;
      -- 이온주입을 하는 LOT는 이온주입을 포함한 다섯 공정이, 이전 LOT는 네 공정이 돌아가며 중지된다.
      failing := coalesce(job.layer_no, 1) = 1 AND lot_no % 5 = 3 AND step.no =
        CASE WHEN lot_start >= first_implant_lot THEN (lot_no / 5) % 5 + 2 ELSE (lot_no / 5) % 4 + 3 END;
      -- 이온주입 불량은 주입량 부족과 에너지 부족이 번갈아 나온다.
      low_energy := failing AND step.process = 'implant' AND (lot_no / 25) % 2 = 1;
      open_defects := CASE WHEN job.layer_no = 2 AND (lot_no / 5) % 3 = 0 THEN 1 ELSE 0 END;
      short_defects := CASE WHEN job.layer_no = 3 AND (lot_no / 5) % 7 = 1 THEN 1 ELSE 0 END;

      IF elapsed < 270 THEN
        CONTINUE WHEN step.process = 'metal';
        observed := round(step.base * (1 + (abs(hashtext(job.lot_id || step.machine || elapsed ||
          coalesce(job.layer_no::text, ''))::bigint) % 21 - 10) / 1000.0)
          + CASE WHEN failing AND elapsed >= 120 THEN step.drift
                 WHEN step.process = 'fill' AND open_defects > 0 AND elapsed >= 120 THEN step.drift ELSE 0 END, 1);
        IF step.process = 'implant' THEN
          observed := round(1 + (abs(hashtext(job.lot_id || 'dose' || elapsed)::bigint) % 21 - 10) / 1000.0
            - CASE WHEN failing AND NOT low_energy AND elapsed >= 120 THEN 0.15 ELSE 0 END, 3);
          energy := round(30 + (abs(hashtext(job.lot_id || 'energy' || elapsed)::bigint) % 21 - 10) / 50.0
            - CASE WHEN low_energy AND elapsed >= 120 THEN 4.2 ELSE 0 END, 2);
        END IF;
        INSERT INTO bandoche.measurements (run_id, equipment_id, measured_at, stage, recovered, elapsed_s,
          implant_dose_e15_cm2, implant_energy_kev,
          exposure_mj_cm2, rf_power_w, chamber_temp_c, polish_pressure_kpa, copper_current_a)
        VALUES (job.run_id, step.machine, ts, step.phase, ts < latest_slot, elapsed,
          CASE WHEN step.process = 'implant' THEN observed END, CASE WHEN step.process = 'implant' THEN energy END,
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
            + CASE WHEN failing AND NOT low_energy THEN step.miss ELSE 0 END, 1);
        END IF;
        depth := CASE WHEN step.process = 'implant' THEN
          round(100 + 2.5 * (abs(hashtext(job.lot_id || 'implant_depth_nm')::bigint) % 201 - 100) / 100.0
            - CASE WHEN low_energy THEN 14 ELSE 0 END, 1) END;
        INSERT INTO bandoche.measurements (run_id, equipment_id, measured_at, stage, recovered,
          sheet_resistance_ohm_sq, implant_depth_nm,
          cd_nm, etch_depth_nm, film_thickness_nm, remaining_thickness_nm, barrier_thickness_nm,
          wiring_resistance_ohm, open_count, short_count)
        VALUES (job.run_id, step.machine, ts, 'measure', ts < latest_slot,
          CASE WHEN step.process = 'implant' THEN observed END, depth,
          CASE WHEN step.process = 'photo' THEN observed END, CASE WHEN step.process = 'etch' THEN observed END,
          CASE WHEN inspection_metric = 'film_thickness_nm' THEN observed END, CASE WHEN step.process = 'cmp' THEN observed END,
          CASE WHEN inspection_metric = 'barrier_thickness_nm' THEN observed END,
          CASE WHEN step.process = 'metal' THEN observed END, CASE WHEN step.process = 'metal' THEN open_defects END,
          CASE WHEN step.process = 'metal' THEN short_defects END)
        ON CONFLICT DO NOTHING RETURNING measurement_id INTO measured;
        IF FOUND AND inspection_metric IS NOT NULL THEN
          PERFORM bandoche.assess_lot_measure(measured, inspection_metric, observed);
          IF step.process = 'implant' THEN
            PERFORM bandoche.assess_lot_measure(measured, 'implant_depth_nm', depth);
          ELSIF step.process = 'metal' THEN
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

REVOKE EXECUTE ON FUNCTION bandoche.tick_lot_flow(timestamptz) FROM PUBLIC, anon, authenticated;
COMMIT;
