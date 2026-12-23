-- 빈 검증 DB에서 실행한다. 예시 기준값은 팀 검토용이며 트랜잭션 끝에 폐기한다.
BEGIN;
INSERT INTO bandoche.process_runs (equipment_id,lot_id,started_at)
VALUES ('INS-01','DEMO-LOT','2026-12-23 01:00:00+00');
INSERT INTO bandoche.run_wafers (run_id,wafer_id,lot_id)
SELECT run_id,'DEMO-W01',lot_id FROM bandoche.process_runs WHERE lot_id='DEMO-LOT';

INSERT INTO bandoche.measurements
  (run_id,equipment_id,measured_at,wafer_id,stage,points_um,thickness_um,ttv_um)
SELECT run_id,equipment_id,started_at,'DEMO-W01','inspect',ARRAY[770,774,775,776,780],775,10
FROM bandoche.process_runs WHERE lot_id='DEMO-LOT';

INSERT INTO bandoche.thresholds
  (equipment_id,metric,unit,limit_unit,normal_limit,warning_limit,version,effective_from,changed_by,reason)
VALUES ('INS-01','ttv_um','µm','µm',4,6,1,'2026-12-23 00:00:00+00','test','연결 확인');
INSERT INTO bandoche.alarms (equipment_id,metric,opened_at)
VALUES ('INS-01','ttv_um','2026-12-23 01:00:00+00');
INSERT INTO bandoche.assessments (measurement_id,threshold_id,level,value,alarm_id)
SELECT m.measurement_id,t.threshold_id,'danger',m.ttv_um,a.alarm_id
FROM bandoche.measurements m
JOIN bandoche.thresholds t USING (equipment_id)
JOIN bandoche.alarms a USING (equipment_id,metric)
WHERE m.wafer_id='DEMO-W01' AND t.metric='ttv_um';

DO $$
BEGIN
  IF (SELECT count(*) FROM bandoche.assessments WHERE level='danger') <> 1 THEN
    RAISE EXCEPTION '검사와 알람 연결 실패';
  END IF;
  BEGIN
    INSERT INTO bandoche.alarms (equipment_id,metric,opened_at) VALUES ('INS-01','ttv_um',now());
    RAISE EXCEPTION '중복 알람 생성';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END $$;
ROLLBACK;
