-- 공정 스키마와 웨이퍼 판정 마이그레이션을 적용한 검증 DB에서만 실행한다.
-- 같은 설비에서 진행한 순차 검사로 알람의 지속, 승격, 해제, 재발을 확인한다.
BEGIN;

INSERT INTO bandoche.equipment (equipment_id, process, name)
VALUES ('Q7-INS','wafer','테스트 검사기'), ('Q7-WAIT','wafer','기준 미등록 검사기');

INSERT INTO bandoche.thresholds
  (equipment_id, metric, unit, limit_unit, target, normal_limit, warning_limit,
   version, effective_from, changed_by, reason)
VALUES
  ('Q7-INS','thickness_um','µm','µm',775,5,10,1,'2026-01-01 00:00Z','test','시연'),
  ('Q7-INS','ttv_um','µm','µm',NULL,4,6,1,'2026-01-01 00:00Z','test','시연'),
  ('Q7-INS','thickness_um','µm','µm',775,1,2,2,'2026-01-01 00:11Z','test','규격 변경'),
  ('Q7-WAIT','ttv_um','µm','µm',NULL,4,6,1,'2026-01-01 00:00Z','test','두께 기준 없음');

INSERT INTO bandoche.process_runs (equipment_id, lot_id, started_at)
VALUES ('Q7-INS','Q7-LOT','2026-01-01 00:00Z'), ('Q7-WAIT','Q7-WAIT-LOT','2026-01-01 00:00Z');
INSERT INTO bandoche.run_wafers (run_id, wafer_id, lot_id)
SELECT run_id, 'Q7-' || n, lot_id
FROM bandoche.process_runs CROSS JOIN generate_series(0,15) AS s(n)
WHERE equipment_id = 'Q7-INS' OR (equipment_id = 'Q7-WAIT' AND n = 15);

-- 같은 측정 시각의 다섯 지점과 요약값을 함께 넣는다. 7·12·13·14번은 결측 또는 잘못된 요약값이다.
WITH input(n, mean_um, half_range) AS (
  VALUES (0,775,2), (1,770,0), (2,780,2), (3,781,3), (4,785,2.5),
         (5,786,4), (6,786,4), (7,775,1), (8,775,1), (9,764,0), (10,775,1),
         (11,780,2), (12,780,1), (13,775,1), (14,775,1), (15,775,1)
)
INSERT INTO bandoche.measurements
  (run_id, equipment_id, measured_at, stage, recovered, wafer_id, points_um, thickness_um, ttv_um)
SELECT r.run_id, r.equipment_id, r.started_at + n * interval '1 minute', 'inspect', n < 8,
       'Q7-' || n,
       ARRAY[mean_um, mean_um - half_range, mean_um + half_range, mean_um,
             CASE n WHEN 7 THEN NULL WHEN 13 THEN 'NaN'::numeric WHEN 14 THEN 0 ELSE mean_um END],
       mean_um, CASE n WHEN 12 THEN 99 ELSE 2 * half_range END
FROM input JOIN bandoche.process_runs r ON
  (n < 15 AND r.equipment_id = 'Q7-INS') OR (n = 15 AND r.equipment_id = 'Q7-WAIT')
ORDER BY n;

DO $$
DECLARE
  summary record;
  account text;
  start_at timestamptz := '2026-01-01 00:00Z';
BEGIN
  -- 같은 검사 재처리는 새 판정, 알람 또는 현재 상태의 해제를 만들지 않는다.
  PERFORM bandoche.assess_wafer(m) FROM bandoche.measurements m
  WHERE m.equipment_id = 'Q7-INS' AND m.wafer_id = 'Q7-0';

  IF EXISTS (
    SELECT 1 FROM bandoche.measurements m
    LEFT JOIN bandoche.assessments a USING (measurement_id)
    LEFT JOIN bandoche.thresholds t USING (threshold_id)
    WHERE m.equipment_id = 'Q7-INS' AND m.wafer_id IN ('Q7-0','Q7-1','Q7-2','Q7-3','Q7-4','Q7-5','Q7-6')
      AND (t.version IS DISTINCT FROM 1 OR a.level IS DISTINCT FROM
        CASE WHEN m.wafer_id IN ('Q7-0','Q7-1','Q7-2') THEN 'normal'
             WHEN m.wafer_id IN ('Q7-3','Q7-4') THEN 'warning' ELSE 'danger' END)
  ) THEN RAISE EXCEPTION '경계값 또는 버전 선택 오류'; END IF;

  IF (SELECT count(*) FROM bandoche.alarms WHERE equipment_id = 'Q7-INS') <> 4
     OR (SELECT count(*) FROM bandoche.alarms WHERE equipment_id = 'Q7-INS'
         AND opened_at = start_at + interval '3 minutes'
         AND cleared_at = start_at + interval '8 minutes') <> 2
     OR (SELECT count(*) FROM bandoche.alarms WHERE equipment_id = 'Q7-INS'
         AND metric = 'thickness_um' AND opened_at = start_at + interval '11 minutes'
         AND cleared_at IS NULL) <> 1 THEN
    RAISE EXCEPTION '중복 알람, 해제 시각 또는 기준 변경 후 재발 오류';
  END IF;

  IF (SELECT count(*) FROM bandoche.assessments a JOIN bandoche.measurements m USING (measurement_id)
      WHERE m.equipment_id = 'Q7-INS' AND a.level = 'pending') <> 7 THEN
    RAISE EXCEPTION '결측, NaN, 0 또는 요약값 불일치 처리 오류';
  END IF;

  SELECT * INTO summary FROM bandoche.wafer_quality('Q7-INS', start_at + interval '5 minutes',
                                                              start_at + interval '9 minutes');
  IF (summary.inspected, summary.defective, summary.defect_rate_pct)
      IS DISTINCT FROM (3::bigint, 2::bigint, 66.7) THEN
    RAISE EXCEPTION '두 항목이 위험인 장을 중복 집계했거나 기간 경계 오류';
  END IF;
  SELECT * INTO summary FROM bandoche.wafer_quality('Q7-INS', NULL, NULL);
  IF (summary.inspected, summary.defective, summary.defect_rate_pct)
      IS DISTINCT FROM (11::bigint, 4::bigint, 36.4) THEN
    RAISE EXCEPTION '주의, 판정 대기 또는 재처리의 불량률 집계 오류';
  END IF;
  SELECT * INTO summary FROM bandoche.wafer_quality('Q7-WAIT', NULL, NULL);
  IF summary.inspected <> 0 OR summary.defective <> 0 OR summary.defect_rate_pct IS NOT NULL THEN
    RAISE EXCEPTION '기준이 없는 검사는 불량률 집계에서 제외해야 함';
  END IF;

  FOREACH account IN ARRAY ARRAY['anon','authenticated','bandoche_app','fabscope_dashboard'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = account) THEN CONTINUE; END IF;
    IF has_function_privilege(account, 'bandoche.assess_wafer(bandoche.measurements)', 'EXECUTE')
       OR has_function_privilege(account, 'bandoche.on_wafer_inspection()', 'EXECUTE')
       OR has_function_privilege(account, 'bandoche.wafer_quality(text,timestamptz,timestamptz)', 'EXECUTE')
          <> (account IN ('bandoche_app','fabscope_dashboard')) THEN
      RAISE EXCEPTION '함수 권한 오류 %', account;
    END IF;
  END LOOP;
END;
$$;

ROLLBACK;
