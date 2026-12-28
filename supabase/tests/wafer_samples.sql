-- #2, #6 설치 후 별도 검증 DB에서 실행한다. 모든 변경은 롤백한다.
BEGIN;
SET LOCAL timezone = 'Asia/Seoul';
DO $$
DECLARE
  t timestamptz := '2040-01-01 00:00:00+00';
  lot text;
  n integer;
BEGIN
  IF has_function_privilege('anon','bandoche.tick_wafer_samples(timestamptz)','EXECUTE')
     OR has_function_privilege('authenticated','bandoche.prune_wafer_samples(timestamptz)','EXECUTE')
  THEN RAISE EXCEPTION '예약 작업 실행 권한 노출'; END IF;
  UPDATE bandoche.wafer_clock SET next_at = t;
  PERFORM bandoche.tick_wafer_samples(t);
  -- 번호 표기(UTC 또는 한국 시간)는 설치한 SQL에 따라 다르다.
  SELECT lot_id INTO STRICT lot FROM bandoche.process_runs WHERE equipment_id = 'SAW-01' AND started_at = t;
  PERFORM bandoche.tick_wafer_samples(t + interval '29 seconds');
  IF (SELECT next_at FROM bandoche.wafer_clock) <> t + interval '30 seconds'
  THEN RAISE EXCEPTION '같은 구간을 재실행함'; END IF;

  PERFORM bandoche.tick_wafer_samples(t + interval '29 minutes 30 seconds');
  SELECT count(*) INTO n FROM bandoche.measurements m
    JOIN bandoche.process_runs r USING (run_id) WHERE r.lot_id = lot AND m.recovered;
  IF n <> 58 THEN RAISE EXCEPTION '복구 표시 오류 %', n; END IF;

  -- 시계를 되돌려도 기존 측정과 작업 연결을 중복 생성하지 않는다.
  UPDATE bandoche.wafer_clock SET next_at = t;
  PERFORM bandoche.tick_wafer_samples(t + interval '30 minutes');
  IF (SELECT count(*) FROM bandoche.process_runs WHERE lot_id = lot) <> 30
    OR (SELECT count(*) FROM bandoche.run_wafers WHERE lot_id = lot) <> 30
    OR (SELECT count(*) FROM bandoche.measurements JOIN bandoche.process_runs USING (run_id)
        WHERE lot_id = lot) <> 60
  THEN RAISE EXCEPTION '중복 생성 또는 누락'; END IF;

  SELECT count(*) INTO n FROM (
    SELECT w.wafer_id FROM bandoche.run_wafers w
    JOIN bandoche.measurements m USING (run_id)
    WHERE w.lot_id = lot
    GROUP BY w.wafer_id
    HAVING count(*) FILTER (WHERE stage='cut' AND wire_speed_m_s > 0 AND feed_mm_min > 0) = 2
       AND count(*) FILTER (WHERE stage='polish' AND polish_pressure_kpa > 0) = 3
       AND count(*) FILTER (WHERE stage='inspect' AND m.wafer_id = w.wafer_id
          AND thickness_um = (SELECT avg(v) FROM unnest(points_um) v)
          AND ttv_um = (SELECT max(v)-min(v) FROM unnest(points_um) v)) = 1
  ) AS complete;
  IF n <> 10 THEN RAISE EXCEPTION '웨이퍼 추적 오류 %', n; END IF;

  IF (SELECT count(*) FROM bandoche.measurements m JOIN bandoche.process_runs r USING (run_id)
      WHERE r.lot_id = lot AND (abs(thickness_um-775) > 10 OR ttv_um > 6)) <> 4
  THEN RAISE EXCEPTION '기본 불량 시나리오 오류'; END IF;

  INSERT INTO bandoche.process_runs(equipment_id, batch_id, method, started_at)
    VALUES ('FUR-01','QA6-BATCH','dry',t);
  INSERT INTO bandoche.run_wafers(run_id, wafer_id, lot_id, position)
    SELECT run_id, lot || '-01', lot, 'inlet' FROM bandoche.process_runs WHERE batch_id='QA6-BATCH';
  PERFORM bandoche.prune_wafer_samples(t + interval '90 days 29 minutes 30 seconds');
  IF EXISTS (SELECT FROM bandoche.process_runs WHERE lot_id = lot)
    OR NOT EXISTS (SELECT FROM bandoche.measurements WHERE measured_at = t + interval '30 minutes')
    OR NOT EXISTS (SELECT FROM bandoche.run_wafers WHERE lot_id = lot AND position='inlet')
  THEN RAISE EXCEPTION '보관 경계 또는 다른 공정 데이터 침범'; END IF;
END $$;
ROLLBACK;
