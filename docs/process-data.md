# 공정 데이터 구조 · #2

[설계 초안 #14](https://github.com/Hyobinssyi/JustDevelop_dashboard/pull/14)의 항목명을 사용한다. 설비 ID는 시연용이며, 불량 판정과 기준값 확정은 공정 담당자가 진행한다. 기존 `bandoche.demo_samples`는 네 라인의 수율·온도 전용이다.

## 설치와 권한

Supabase SQL Editor에서 [기존 앱 계정 설정](../README.md)을 마친 후 [공정 테이블 생성 SQL](../supabase/migrations/20261223090000_process_data.sql)을 새 DB에 한 번 실행한다. 이미 테이블이 있는 DB에는 재실행하지 않는다. 모든 테이블은 `bandoche` 스키마에 있고 행 수준 보안이 적용된다. 기존 앱 계정(`fabscope_dashboard` 또는 `bandoche_app`)은 조회만 한다. 관리자와 서버 예약 작업이 쓰기를 담당하고 웹 요청에는 관리자 연결을 제공하지 않는다.

## 저장 단위

| 테이블 | 한 줄의 의미 | 연결 키 |
| --- | --- | --- |
| processes | 공정 하나. 웨이퍼 제조 `wafer`, 산화 `oxidation`, 포토 `photo`, 식각 `etch`, 증착 `deposition`, CMP `cmp` | process |
| equipment | 설비 한 대. 절단 SAW-01, 연마 POL-01, 검사 INS-01, 확산로 FUR-01 | equipment_id, process |
| process_runs | 설비 한 대의 작업 시작·종료. 웨이퍼는 lot_id, 산화는 batch_id와 method(dry/wet) | run_id, equipment_id |
| run_wafers | 작업에 투입된 웨이퍼와 원래 생산 묶음. 산화 검사 대상에만 inlet/middle/outlet 지정 | run_id, wafer_id, lot_id |
| measurements | 30초 신호 한 묶음 또는 완료 검사 한 건 | measurement_id, run_id, equipment_id |
| thresholds | 설비·항목·산화 방식별 기준 버전, 적용 시작일, 변경자, 사유 | threshold_id |
| assessments | 측정값에 실제 적용한 기준과 판정. normal/warning/danger/pending | measurement_id, threshold_id, alarm_id |
| alarms | 같은 설비·항목·방식·위치에서 시작한 이상 한 건. 확인과 해제는 별도 시각 | alarm_id |

- 시각은 시간대가 포함된 값으로 저장한다. 웨이퍼 번호는 작업 사이에 재사용하고 다른 웨이퍼에 중복 발급하지 않는다.
- `cut`은 wire_speed_m_s, feed_mm_min, `polish`는 polish_pressure_kpa를 기록한다. `inspect`는 웨이퍼당 한 번 points_um(중앙·상·하·좌·우), thickness_um, ttv_um을 저장한다.
- `heat/hold/cool`은 furnace_temp_c, elapsed_s, gas_flow_slm을 기록한다. `oxide`는 위치별 oxide_thickness_nm, `uniformity`는 배치별 nonuniformity_pct를 기록한다. 결측은 NULL, 복구한 행은 recovered=true다.
- 포토~CMP는 `expose/etch/deposit/cmp`에 장비 조건, `measure`에 LOT 대표 검사값을 기록한다. 항목은 [LOT 흐름](lot-flow.md)에 있다.
- 판정할 때 웨이퍼는 측정 시각, 산화는 배치 시작 시각의 최신 유효 버전을 쓴다. 기준의 단위(unit)와 한계의 단위(limit_unit)를 분리한다. 새 기준은 새 행으로 추가한다. 알람이 계속되면 같은 alarm_id를 판정에 연결한다.

## 예시와 검증

[검증 SQL](../supabase/tests/process_data.sql)은 비어 있는 검증 DB에서 실행한다. 웨이퍼 DEMO-W01의 다섯 지점이 770, 774, 775, 776, 780 µm이면 평균은 775 µm, 차이는 10 µm다. 예시 한계 4/6 µm를 사용한 위험 판정과 알람을 연결한 뒤 중복 알람 차단을 확인하고 롤백한다.

```sql
SELECT e.process, m.equipment_id, m.measured_at, m.wafer_id, t.metric,
       a.value, t.unit, t.version, a.level, l.opened_at, l.cleared_at
FROM bandoche.measurements m
JOIN bandoche.equipment e USING (equipment_id)
JOIN bandoche.assessments a USING (measurement_id)
JOIN bandoche.thresholds t USING (threshold_id)
LEFT JOIN bandoche.alarms l USING (alarm_id)
ORDER BY m.measured_at DESC LIMIT 20;
```

## 90일 저장 용량

절단 신호 10,000줄과 검사 한 줄로 측정한 테이블 및 색인 합계는 2,064,384바이트다. 동일한 크기로 설비 한 대가 30초마다 기록하면 90일에 259,200줄, 약 53.5MB다. 절단기·연마기·확산로 각 한 대가 계속 가동되면 약 161MB로 추산한다.

무료 한도 500MB에는 기존 네 라인 기록과 실행 로그, 검사·알람 및 다른 표도 포함된다. 검사 빈도와 설비 수에 따라 실제 사용량이 달라진다. #6과 #10에서 생성기를 연결할 때 새 측정값과 관련 기록의 90일 정리 및 용량을 함께 검증한다. 기존 정리 작업은 demo_samples와 기존 실행 로그만 대상으로 한다.
