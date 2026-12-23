# 웨이퍼 목업과 번호별 조회 · #6

## 팀장 설치 순서

1. [기존 30초 예약 작업](../supabase/migrations/20261222153000_fabscope_cron.sql)과 [공정 테이블](../supabase/migrations/20261223090000_process_data.sql)이 설치된 팀 Supabase를 선택한다. 이미 적용한 공통 SQL은 다시 실행하지 않는다.
2. SQL Editor에서 관리자 권한으로 [웨이퍼 생성 SQL](../supabase/migrations/20261223090600_wafer_samples.sql)을 실행한다. GitHub 병합과 Vercel 배포만으로는 이 SQL이 실행되지 않는다. 웹 계정은 기존 읽기 권한만 사용한다.
3. 아래 쿼리를 30초 이상 간격으로 두 번 실행한다. 사이트를 열지 않아도 `next_at`이 진행되고 새 행이 생겨야 한다. 한 장의 검사 결과는 3분마다 추가된다.

```sql
SELECT next_at FROM bandoche.wafer_clock;
SELECT jobname, schedule, active FROM cron.job
WHERE jobname IN ('fabscope-wafer-samples', 'fabscope-wafer-cleanup');
SELECT measured_at, equipment_id, stage, wafer_id, recovered
FROM bandoche.measurements
WHERE equipment_id IN ('SAW-01', 'POL-01', 'INS-01')
ORDER BY measured_at DESC LIMIT 8;
```

## 시연 주기와 복구

UTC 30분 구간마다 한 LOT에 10장을 순서대로 가공한다. 예를 들어 `WF6-202612230900-01`은 2026년 12월 23일 09:00 UTC에 시작한 LOT `WF6-202612230900`의 첫 장이다. `WF6-`는 목업 정리용 예약 접두사다. 수동 작업에 재사용하지 않는다.

| 시작 후 | 설비와 단계 | 기록 |
| --- | --- | --- |
| 0초, 30초 | SAW-01 · cut | 와이어 속도(m/s), 잉곳 이송 속도(mm/min) |
| 60초, 90초, 120초 | POL-01 · polish | 연마 압력(kPa) |
| 150초 | INS-01 · inspect | 중앙·상·하·좌·우 5점, 평균 두께, 최대−최소 편차(µm) |

기본 [시연 기준](process-criteria.md)에서 4·5번은 두께 위험, 8번은 편차 위험, 9번은 둘 다 위험이다. 한 LOT에서 불량은 총 4장이다. 시연값은 동일한 시각에 동일하게 생성된다. 등급은 생성기가 결정하지 않는다.

- `fabscope-wafer-samples`는 기존 pg_cron과 같은 30초 주기에 별도 시계를 잠근다. 최초에 직전 1장과 현재 진행분을 채우고, 중단 후에는 보관 기간 안에서 밀린 순서대로 실행당 최대 600개 구간을 복구한다. 현재 구간 이전 값은 `recovered=true`다.
- `fabscope-wafer-cleanup`은 매일 한국 시간 03:10에 90일이 지난 목업 측정값과 연결된 판정, 참조가 끝난 작업과 해제된 알람을 정리한다. 두 예약 작업의 실행 로그는 7일 보관한다. 산화 공정의 웨이퍼 참조는 유지한다.

## 화면에서 조회하기

먼저 [공통 API](process-api.md)의 `/api/processes?view=latest&equipment_id=INS-01`에서 최근 검사 행의 `wafer_id`를 얻는다. 아래 예시 번호를 그 값으로 교체한다.

```http
GET /api/wafers?wafer_id=WF6-202612230900-01
```

응답은 `{ "source": "supabase", "view": "trace", "items": [...] }` 형태다. `items`는 측정 시각 오름차순이며 `run_wafers`를 통해 검사 전 신호에도 웨이퍼 번호와 LOT가 붙는다. `stage`가 `inspect`인 행에서 `points_um`, `thickness_um`, `ttv_um`을 읽는다. 진행 중이거나 보관 경계에 걸친 웨이퍼는 일부 단계만 있을 수 있다. 없는 번호는 빈 배열, 누락·중복·잘못된 인자는 HTTP 400이다.

[검증 SQL](../supabase/tests/wafer_samples.sql)은 별도 검증 DB에서 실행한다. 테스트용 시계를 이동하고 만료 정리까지 수행한 뒤 롤백한다.
