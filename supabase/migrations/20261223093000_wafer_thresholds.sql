-- #9. 공정 스키마(#2) 설치 후 SQL Editor에서 실행한다.
-- docs/process-criteria.md의 웨이퍼 시연 기준 1판을 등록한다. 다시 실행해도 중복되지 않는다.
-- 실제 양산 규격이 아니다. 기준을 바꿀 때는 이 행을 고치지 않고 다음 버전을 새 행으로 추가한다.
INSERT INTO bandoche.thresholds
  (equipment_id, metric, unit, limit_unit, target, normal_limit, warning_limit,
   version, effective_from, changed_by, reason)
VALUES
  ('INS-01', 'thickness_um', 'µm', 'µm', 775, 5, 10,
   1, '2026-12-23T00:00:00+09:00', '공정 담당자', '시연용 초기 기준 (#5)'),
  -- TTV는 0에서 멀어질수록 나쁘므로 목표값 없이 상한만 둔다.
  ('INS-01', 'ttv_um', 'µm', 'µm', NULL, 4, 6,
   1, '2026-12-23T00:00:00+09:00', '공정 담당자', '시연용 초기 기준 (#5)')
ON CONFLICT DO NOTHING;
