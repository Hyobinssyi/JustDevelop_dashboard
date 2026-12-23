-- #22 (웨이퍼). 20261223090600과 090700 다음에 실행한다. 생성기에 불량 LOT 시나리오를 더한다.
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
    lot := 'WF6-' || to_char(date_bin('30 minutes', ts, timestamptz 'epoch'), 'YYYYMMDDHH24MI');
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

REVOKE EXECUTE ON FUNCTION bandoche.tick_wafer_samples(timestamptz) FROM PUBLIC, anon, authenticated;
COMMIT;
