-- #2와 산화 SQL 설치 후 검증 DB의 SQL Editor에서 실행한다. 모든 변경은 롤백한다.
BEGIN;
DO $$
DECLARE
  t timestamptz := '2040-01-01 00:00:00+00';
  sample record;
  job bigint;
  n integer;
BEGIN
  IF has_table_privilege('bandoche_app', 'bandoche.thresholds', 'INSERT')
     OR has_function_privilege('anon', 'bandoche.tick_oxidation_samples(timestamptz)', 'EXECUTE')
     OR has_function_privilege('anon', 'bandoche.save_oxidation_equipment(text,text,text)', 'EXECUTE')
  THEN RAISE EXCEPTION '권한 노출'; END IF;

  -- 실제 확산로의 알람과 섞이지 않도록 시험 설비를 쓴다.
  INSERT INTO bandoche.equipment (equipment_id, process, name) VALUES ('QA-FUR', 'oxidation', '시험 확산로');
  INSERT INTO bandoche.thresholds (equipment_id, metric, method, unit, limit_unit, target,
      normal_limit, warning_limit, version, effective_from, changed_by, reason)
    SELECT 'QA-FUR', metric, method, unit, limit_unit, target, normal_limit, warning_limit,
      version, effective_from, changed_by, reason
    FROM bandoche.thresholds WHERE equipment_id = 'FUR-01' AND version = 1;

  -- docs/process-criteria.md의 검증 예시: 건식 B01, 습식 B02, 건식 B03
  FOR sample IN SELECT * FROM (VALUES
      (1, 'dry', ARRAY[95, 100, 105]::numeric[], 1000),
      (2, 'wet', ARRAY[490, 500, 510]::numeric[], 1011),
      (3, 'dry', ARRAY[99, 100, 101]::numeric[], 1000)) AS s(no, method, nm, temp) ORDER BY no LOOP
    INSERT INTO bandoche.process_runs (equipment_id, batch_id, method, started_at)
      VALUES ('QA-FUR', 'QA-B0' || sample.no, sample.method, t + sample.no * interval '10 minutes')
      RETURNING run_id INTO job;
    INSERT INTO bandoche.run_wafers (run_id, wafer_id, lot_id, position)
      SELECT job, 'QA-' || sample.no || '-' || p, 'QA-LOT', p FROM unnest(ARRAY['inlet','middle','outlet']) p;
    INSERT INTO bandoche.measurements (run_id, equipment_id, measured_at, stage, furnace_temp_c)
      VALUES (job, 'QA-FUR', t + sample.no * interval '10 minutes' + interval '2 minutes', 'hold', sample.temp);
    INSERT INTO bandoche.measurements (run_id, equipment_id, measured_at, stage, wafer_id, oxide_thickness_nm)
      SELECT job, 'QA-FUR', t + sample.no * interval '10 minutes' + interval '9 minutes', 'oxide',
        'QA-' || sample.no || '-' || (ARRAY['inlet','middle','outlet'])[i], sample.nm[i]
      FROM generate_series(1, 3) i;
    INSERT INTO bandoche.measurements (run_id, equipment_id, measured_at, stage, nonuniformity_pct)
      VALUES (job, 'QA-FUR', t + sample.no * interval '10 minutes' + interval '9 minutes', 'uniformity',
        (sample.nm[3] - sample.nm[1]) * 100 / (2 * (sample.nm[1] + sample.nm[2] + sample.nm[3]) / 3));
  END LOOP;
  PERFORM bandoche.assess_oxidation(t, t + interval '1 hour');
  PERFORM bandoche.assess_oxidation(t, t + interval '1 hour');

  -- B01: 입구·출구 주의, 비균일도 위험. B02: 온도 위험. 건식 알람은 B03에서 해제.
  SELECT count(*) INTO n FROM bandoche.alarms WHERE equipment_id = 'QA-FUR';
  IF n <> 4 THEN RAISE EXCEPTION '알람 수 오류 %', n; END IF;
  SELECT count(*) INTO n FROM bandoche.alarms
    WHERE equipment_id = 'QA-FUR' AND method = 'dry' AND cleared_at IS NOT NULL;
  IF n <> 3 THEN RAISE EXCEPTION '해제 오류 %', n; END IF;
  SELECT count(*) INTO n FROM bandoche.assessments a JOIN bandoche.measurements m USING (measurement_id)
    WHERE m.equipment_id = 'QA-FUR';
  IF n <> 15 THEN RAISE EXCEPTION '중복 판정 또는 누락 %', n; END IF;
  IF (SELECT string_agg(a.level, ',' ORDER BY w.position) FROM bandoche.assessments a
      JOIN bandoche.measurements m USING (measurement_id)
      JOIN bandoche.run_wafers w ON w.run_id = m.run_id AND w.wafer_id = m.wafer_id
      JOIN bandoche.process_runs r ON r.run_id = m.run_id WHERE r.batch_id = 'QA-B01')
     <> 'warning,normal,warning'
  THEN RAISE EXCEPTION '위치별 판정 오류'; END IF;

  -- 새 기준은 버전을 올리고 방식별로 따로 저장한다.
  n := bandoche.save_oxidation_threshold('QA-FUR', 'oxide_thickness_nm', 'dry', 100, 6, 8, '시험', '버전 확인');
  IF n <> 2 OR (SELECT count(*) FROM bandoche.thresholds WHERE equipment_id = 'QA-FUR'
      AND metric = 'oxide_thickness_nm' AND method = 'wet') <> 1
  THEN RAISE EXCEPTION '기준 버전 오류'; END IF;
  IF NOT bandoche.save_oxidation_equipment('QA-FUR', '이름 변경', '설명')
     OR bandoche.save_oxidation_equipment('SAW-01', '변경 불가', '')
  THEN RAISE EXCEPTION '설비 저장 범위 오류'; END IF;

  -- #22: 검사를 통과한 웨이퍼만 같은 LOT ID로 투입한다. 위험 웨이퍼 1장은 빠진다.
  INSERT INTO bandoche.process_runs (equipment_id, lot_id, started_at)
    VALUES ('INS-01', 'QA-WLOT', t - interval '40 minutes') RETURNING run_id INTO job;
  INSERT INTO bandoche.run_wafers (run_id, wafer_id, lot_id)
    SELECT job, 'QA-WLOT-' || i, 'QA-WLOT' FROM generate_series(1, 4) i;
  INSERT INTO bandoche.measurements (run_id, equipment_id, measured_at, stage, wafer_id, points_um, thickness_um, ttv_um)
    SELECT job, 'INS-01', t - interval '40 minutes' + i * interval '30 seconds', 'inspect', 'QA-WLOT-' || i,
      array_fill(um, ARRAY[5]), um, 0
    FROM (SELECT i, CASE i WHEN 2 THEN 800 ELSE 775 END::numeric AS um FROM generate_series(1, 4) i) s;

  -- 생성기: 배치 하나(20시점)를 두 번 실행해도 중복이 없다.
  UPDATE bandoche.oxidation_sample_clock SET next_at = t;
  PERFORM bandoche.tick_oxidation_samples(t + interval '9 minutes 30 seconds');
  UPDATE bandoche.oxidation_sample_clock SET next_at = t;
  PERFORM bandoche.tick_oxidation_samples(t + interval '9 minutes 30 seconds');
  SELECT count(*) INTO n FROM bandoche.measurements m JOIN bandoche.process_runs r USING (run_id)
    WHERE r.batch_id LIKE 'OX10-%' AND r.started_at = t;
  IF n <> 23 THEN RAISE EXCEPTION '생성 수 오류 %', n; END IF;
  IF (SELECT string_agg(w.wafer_id, ',' ORDER BY w.wafer_id) FROM bandoche.run_wafers w
      JOIN bandoche.process_runs r USING (run_id) WHERE r.batch_id LIKE 'OX10-%' AND r.started_at = t AND w.lot_id = 'QA-WLOT')
     IS DISTINCT FROM 'QA-WLOT-1,QA-WLOT-3,QA-WLOT-4'
  THEN RAISE EXCEPTION 'LOT 진입 오류'; END IF;
  -- 다음 구간에는 새 LOT가 없으므로 같은 LOT를 다시 투입하지 않는다.
  PERFORM bandoche.tick_oxidation_samples(t + interval '19 minutes 30 seconds');
  IF (SELECT count(DISTINCT run_id) FROM bandoche.run_wafers WHERE lot_id = 'QA-WLOT') <> 2
  THEN RAISE EXCEPTION 'LOT 중복 투입'; END IF;

  PERFORM bandoche.prune_oxidation_samples(t + interval '91 days');
  IF EXISTS (SELECT 1 FROM bandoche.process_runs WHERE batch_id LIKE 'OX10-%')
     OR NOT EXISTS (SELECT 1 FROM bandoche.process_runs WHERE batch_id = 'QA-B01')
  THEN RAISE EXCEPTION '보관 정리 범위 오류'; END IF;
END $$;
SELECT '산화 검증 통과' AS result;
ROLLBACK;
