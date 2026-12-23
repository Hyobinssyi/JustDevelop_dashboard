-- #22 (산화). 20261223100000_oxidation.sql과 웨이퍼 판정 SQL(20261223090700) 다음에 실행한다.
-- 산화 배치가 웨이퍼 검사를 통과한 LOT를 같은 ID로 받도록 생성기를 바꾼다. 기존 배치는 그대로 둔다.
BEGIN;
SET LOCAL search_path = pg_catalog;

CREATE INDEX IF NOT EXISTS oxidation_lot_lookup ON bandoche.run_wafers (lot_id, run_id);

-- 진입 조건: LOT의 30분 검사 구간이 끝났고, 위험·판정 대기가 없는 웨이퍼가 3장 이상이며,
-- 아직 산화에 투입하지 않은 LOT. 통과한 웨이퍼만 배치에 싣고 처음·가운데·끝 장을 검사한다.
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
          VALUES (machine, 'OX10-' || machine || '-' || to_char(start_at, 'YYYYMMDDHH24MI'), kind, start_at)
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
REVOKE EXECUTE ON FUNCTION bandoche.tick_oxidation_samples(timestamptz) FROM PUBLIC, anon, authenticated;
COMMIT;
