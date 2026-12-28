-- #22. 20261223120000 다음에 실행한다. 다시 실행해도 된다.
-- 새 LOT와 산화 배치 번호의 시각을 한국 시간으로 적는다. 측정 시각은 계속 UTC로 저장하고 기존 번호는 바꾸지 않는다.
-- 세 생성기는 번호와 관련된 부분만 바뀐다. 공정 시간, 기준, 불량이 나오는 순서는 그대로다.
BEGIN;
SET LOCAL search_path = pg_catalog;

CREATE OR REPLACE FUNCTION bandoche.tick_wafer_samples(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog SET timezone = 'UTC' AS $$
DECLARE
  latest_slot timestamptz := date_bin('30 seconds', p_now, timestamptz 'epoch');
  first_slot timestamptz;
  last_slot timestamptz;
  ts timestamptz;
  cycle_start timestamptz;
  step_no integer;
  wafer_no integer;
  lot text;
  old_lot text;
  lot_start timestamptz;
  wafer text;
  machine text;
  phase text;
  began timestamptz;
  job bigint;
  center_um numeric;
  spread_um numeric;
BEGIN
  -- 동시 실행을 직렬화하고, 저장이 실패하면 시계도 함께 롤백한다.
  SELECT next_at INTO STRICT first_slot FROM bandoche.wafer_clock WHERE singleton FOR UPDATE;
  IF first_slot > latest_slot THEN RETURN; END IF;
  first_slot := greatest(first_slot, latest_slot - interval '90 days' + interval '30 seconds');
  -- 긴 중단 뒤에도 한 트랜잭션에서 최대 600시점만 순서대로 복구한다.
  last_slot := least(latest_slot, first_slot + 599 * interval '30 seconds');
  FOR ts IN SELECT t FROM generate_series(first_slot, last_slot, interval '30 seconds') t ORDER BY t LOOP
    cycle_start := date_bin('3 minutes', ts, timestamptz 'epoch');
    step_no := extract(epoch FROM ts - cycle_start)::integer / 30;
    wafer_no := extract(minute FROM cycle_start)::integer % 30 / 3 + 1;
    lot_start := date_bin('30 minutes', ts, timestamptz 'epoch');
    lot := 'WF6-' || to_char(lot_start AT TIME ZONE 'Asia/Seoul', 'YYYYMMDDHH24MI');
    -- 바꾸기 전에 UTC 번호로 시작한 LOT는 그 번호로 끝낸다.
    old_lot := 'WF6-' || to_char(lot_start, 'YYYYMMDDHH24MI');
    IF EXISTS (SELECT 1 FROM bandoche.process_runs WHERE lot_id = old_lot
               AND started_at >= lot_start AND started_at < lot_start + interval '30 minutes') THEN lot := old_lot; END IF;
    wafer := lot || '-' || lpad(wafer_no::text, 2, '0');

    -- 3분을 6구간으로 압축한 시연 공정. 설비가 바뀌어도 웨이퍼 번호는 같다.
    IF step_no < 2 THEN
      machine := 'SAW-01'; phase := 'cut'; began := cycle_start;
    ELSIF step_no < 5 THEN
      machine := 'POL-01'; phase := 'polish'; began := cycle_start + interval '1 minute';
    ELSE
      machine := 'INS-01'; phase := 'inspect'; began := ts;
    END IF;
    SELECT run_id INTO job FROM bandoche.process_runs
      WHERE lot_id = lot AND equipment_id = machine AND started_at = began;
    IF NOT FOUND THEN
      INSERT INTO bandoche.process_runs (equipment_id, lot_id, started_at)
        VALUES (machine, lot, began) RETURNING run_id INTO job;
      INSERT INTO bandoche.run_wafers (run_id, wafer_id, lot_id) VALUES (job, wafer, lot);
    END IF;
    IF step_no IN (1, 4, 5) THEN
      UPDATE bandoche.process_runs SET ended_at = ts WHERE run_id = job AND ended_at IS NULL;
    END IF;

    -- 기본 기준에서 평균 두께와 TTV의 정상·주의·위험·지속·복귀를 재현한다.
    -- 등급은 여기서 저장하지 않고 실제 판정 시점의 기준 버전으로 결정한다.
    center_um := (ARRAY[775,780,782,786,787,775,773,774,764,775])[wafer_no];
    spread_um := (ARRAY[2,4,4,4,4,2,5,8,8,3])[wafer_no];
    -- #22: LOT 5개 중 1개는 전체 두께가 벗어나 웨이퍼 단계에서 중지되는 불량 시나리오다.
    IF floor(extract(epoch FROM cycle_start) / 1800)::bigint % 5 = 4 THEN center_um := 795; END IF;
    INSERT INTO bandoche.measurements
      (run_id, equipment_id, measured_at, stage, recovered, wire_speed_m_s, feed_mm_min,
       polish_pressure_kpa, wafer_id, points_um, thickness_um, ttv_um)
    VALUES (
      job, machine, ts, phase, ts < latest_slot,
      CASE WHEN phase = 'cut' THEN 15 + step_no * 0.2 - (center_um - 775) * 0.05 END,
      CASE WHEN phase = 'cut' THEN 0.4 + (wafer_no % 3 + step_no) * 0.02 END,
      CASE WHEN phase = 'polish' THEN 18 + spread_um * 0.4 + (step_no - 2) * 0.3 END,
      CASE WHEN phase = 'inspect' THEN wafer END,
      CASE WHEN phase = 'inspect' THEN ARRAY[center_um, center_um - spread_um*0.5,
        center_um + spread_um*0.5, center_um - spread_um*0.25, center_um + spread_um*0.25] END,
      CASE WHEN phase = 'inspect' THEN center_um END,
      CASE WHEN phase = 'inspect' THEN spread_um END
    ) ON CONFLICT DO NOTHING;
  END LOOP;
  UPDATE bandoche.wafer_clock SET next_at = last_slot + interval '30 seconds' WHERE singleton;
END;
$$;

CREATE OR REPLACE FUNCTION bandoche.tick_oxidation_samples(p_now timestamptz DEFAULT now())
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog SET timezone = 'UTC' AS $$
DECLARE
  latest_slot timestamptz := date_bin('30 seconds', p_now, timestamptz 'epoch');
  first_slot timestamptz;
  last_slot timestamptz;
  ts timestamptz;
  start_at timestamptz;
  elapsed integer;
  lot_no bigint;
  scenario integer;
  next_lot record;
  machine text;
  batch text;
  kind text;
  phase text;
  job record;
  total integer;
  temp numeric;
BEGIN
  SELECT next_at INTO STRICT first_slot FROM bandoche.oxidation_sample_clock WHERE singleton FOR UPDATE;
  IF first_slot > latest_slot THEN RETURN; END IF;
  first_slot := greatest(first_slot, latest_slot - interval '90 days' + interval '30 seconds');
  last_slot := least(latest_slot, first_slot + 599 * interval '30 seconds');

  FOR ts IN SELECT t FROM generate_series(first_slot, last_slot, interval '30 seconds') t ORDER BY t LOOP
    start_at := date_bin('10 minutes', ts, timestamptz 'epoch');
    elapsed := extract(epoch FROM ts - start_at)::integer;

    -- 새 배치는 10분 구간의 첫 시점에만 만든다. 대기 중인 LOT가 없으면 확산로는 쉰다.
    IF elapsed = 0 AND NOT EXISTS (
      SELECT 1 FROM bandoche.process_runs r JOIN bandoche.equipment e USING (equipment_id)
      WHERE e.process = 'oxidation' AND r.batch_id LIKE 'OX10-%' AND r.started_at = start_at
    ) THEN
      SELECT i.lot_id, min(i.measured_at) AS began,
             array_agg(i.wafer_id ORDER BY i.wafer_id) FILTER (WHERE i.passed) AS wafers
      INTO next_lot
      FROM (
        SELECT w.lot_id, m.wafer_id, m.measured_at,
               count(a.level) > 0 AND bool_and(a.level IN ('normal', 'warning')) AS passed
        FROM bandoche.measurements m
        JOIN bandoche.run_wafers w ON w.run_id = m.run_id AND w.wafer_id = m.wafer_id
        LEFT JOIN bandoche.assessments a ON a.measurement_id = m.measurement_id
        WHERE m.stage = 'inspect' AND m.measured_at >= start_at - interval '6 hours' AND m.measured_at < start_at
        GROUP BY w.lot_id, m.wafer_id, m.measured_at
      ) i
      WHERE NOT EXISTS (
        SELECT 1 FROM bandoche.run_wafers w
        JOIN bandoche.process_runs r USING (run_id)
        JOIN bandoche.equipment e USING (equipment_id)
        WHERE w.lot_id = i.lot_id AND e.process = 'oxidation')
      GROUP BY i.lot_id
      HAVING date_bin('30 minutes', max(i.measured_at), timestamptz 'epoch') + interval '30 minutes' <= start_at
         AND count(*) FILTER (WHERE i.passed) >= 3
      ORDER BY min(i.measured_at) LIMIT 1;

      IF FOUND THEN
        -- 설비와 방식은 LOT 시각으로 정해 같은 입력이면 같은 결과가 나온다.
        lot_no := floor(extract(epoch FROM next_lot.began) / 1800)::bigint;
        machine := CASE WHEN lot_no % 2 = 0 THEN 'FUR-01' ELSE 'FUR-02' END;
        kind := CASE WHEN (lot_no / 2) % 2 = 0 THEN 'dry' ELSE 'wet' END;
        total := cardinality(next_lot.wafers);
        INSERT INTO bandoche.process_runs (equipment_id, batch_id, method, started_at)
          VALUES (machine, 'OX10-' || machine || '-' || to_char(start_at AT TIME ZONE 'Asia/Seoul', 'YYYYMMDDHH24MI'), kind, start_at)
          RETURNING run_id, batch_id INTO job;
        INSERT INTO bandoche.run_wafers (run_id, wafer_id, lot_id, position)
          SELECT job.run_id, u.wafer_id, next_lot.lot_id,
            CASE u.no WHEN 1 THEN 'inlet' WHEN (total + 1) / 2 THEN 'middle' WHEN total THEN 'outlet' END
          FROM unnest(next_lot.wafers) WITH ORDINALITY AS u(wafer_id, no);
      END IF;
    END IF;

    FOR job IN
      SELECT r.run_id, r.batch_id, r.equipment_id, r.method, min(w.lot_id) AS lot_id
      FROM bandoche.process_runs r
      JOIN bandoche.equipment e USING (equipment_id)
      JOIN bandoche.run_wafers w USING (run_id)
      WHERE e.process = 'oxidation' AND r.batch_id LIKE 'OX10-%' AND r.started_at = start_at
      GROUP BY r.run_id
    LOOP
      batch := job.batch_id;
      -- LOT 번호에 따라 정상, 위치별 편차, 온도 이탈, 얇은 막을 되풀이한다.
      SELECT (floor(extract(epoch FROM min(m.measured_at)) / 1800)::bigint % 5)::integer INTO scenario
      FROM bandoche.measurements m JOIN bandoche.run_wafers w ON w.run_id = m.run_id AND w.wafer_id = m.wafer_id
      WHERE w.lot_id = job.lot_id AND m.stage = 'inspect';
      -- 이 SQL 전에 만들어져 웨이퍼 검사 기록이 없는 배치는 정상으로 마무리한다.
      scenario := coalesce(scenario, 0);

      IF elapsed < 570 THEN
        phase := CASE WHEN elapsed < 60 THEN 'heat' WHEN elapsed < 420 THEN 'hold' ELSE 'cool' END;
        temp := CASE phase
            WHEN 'heat' THEN 600 + elapsed * 6
            WHEN 'hold' THEN 1000 + CASE WHEN scenario = 2 AND elapsed BETWEEN 180 AND 300 THEN 12 ELSE 0 END
            ELSE 1000 - (elapsed - 420) * 2 END
          + (abs(hashtext(batch || elapsed)::bigint) % 401 - 200) / 100.0;
        INSERT INTO bandoche.measurements
          (run_id, equipment_id, measured_at, stage, recovered, furnace_temp_c, elapsed_s, gas_flow_slm)
        VALUES (job.run_id, job.equipment_id, ts, phase, ts < latest_slot, round(temp, 1), elapsed,
          CASE WHEN phase = 'hold' THEN 5 + (abs(hashtext(batch || elapsed || 'g')::bigint) % 41 - 20) / 100.0 ELSE 0 END)
        ON CONFLICT DO NOTHING;
      ELSE
        INSERT INTO bandoche.measurements
          (run_id, equipment_id, measured_at, stage, recovered, wafer_id, oxide_thickness_nm)
        SELECT job.run_id, job.equipment_id, ts, 'oxide', ts < latest_slot, w.wafer_id,
          round((CASE job.method WHEN 'dry' THEN 100 ELSE 500 END) * (1
            + CASE scenario
                WHEN 1 THEN 0.05 * CASE w.position WHEN 'inlet' THEN -1 WHEN 'outlet' THEN 1 ELSE 0 END
                WHEN 3 THEN -0.04 ELSE 0 END
            + (abs(hashtext(batch || w.position)::bigint) % 161 - 80) / 10000.0), 2)
        FROM bandoche.run_wafers w WHERE w.run_id = job.run_id AND w.position IS NOT NULL
        ON CONFLICT DO NOTHING;
        INSERT INTO bandoche.measurements
          (run_id, equipment_id, measured_at, stage, recovered, nonuniformity_pct)
        SELECT job.run_id, job.equipment_id, ts, 'uniformity', ts < latest_slot,
          (max(oxide_thickness_nm) - min(oxide_thickness_nm)) * 100 / (2 * avg(oxide_thickness_nm))
        FROM bandoche.measurements WHERE run_id = job.run_id AND stage = 'oxide'
        HAVING count(*) = 3
        ON CONFLICT DO NOTHING;
        UPDATE bandoche.process_runs SET ended_at = ts WHERE run_id = job.run_id AND ended_at IS NULL;
      END IF;
    END LOOP;
  END LOOP;

  PERFORM bandoche.assess_oxidation(first_slot, last_slot);
  UPDATE bandoche.oxidation_sample_clock SET next_at = last_slot + interval '30 seconds' WHERE singleton;
END;
$$;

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
      -- 번호의 표기 시간대와 상관없이 웨이퍼 제조를 시작한 시각으로 정한다.
      SELECT floor(extract(epoch FROM min(r.started_at)) / 1800)::bigint INTO lot_no
      FROM bandoche.process_runs r WHERE r.lot_id = job.lot_id;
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

REVOKE EXECUTE ON FUNCTION bandoche.tick_wafer_samples(timestamptz), bandoche.tick_oxidation_samples(timestamptz),
  bandoche.tick_lot_flow(timestamptz) FROM PUBLIC, anon, authenticated;
COMMIT;
