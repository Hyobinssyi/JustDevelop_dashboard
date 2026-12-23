# 웨이퍼 검사 판정과 불량률 · #7

## 팀장 설치 및 확인

1. [공통 공정 테이블](process-data.md)과 [웨이퍼 목업](wafer-samples.md)을 적용한 팀 Supabase에서 [판정 SQL](../supabase/migrations/20261223090700_wafer_quality.sql)을 관리자 권한으로 실행한다. GitHub 병합이나 Vercel 빌드는 SQL을 실행하지 않는다.
2. 최초 설치 시 기존 검사를 시각순으로 판정하고, 이후에는 `inspect` 행이 추가될 때마다 같은 트랜잭션에서 판정한다. 설치 중에는 측정 테이블 쓰기가 잠시 대기하므로 데이터가 쌓이기 전에 설치하는 것이 좋다. #6 생성기는 과거부터 순차 복구한다. 별도로 데이터를 넣을 때도 설비별 측정 시각순으로 입력한다.
3. 아래 쿼리로 최근 1시간을 확인한다. 웹 계정은 읽기와 불량률 조회만 가능하다. 10장짜리 시연 LOT 전체를 기본 기준으로 판정하면 불량은 4장이다. 조회 구간이나 기준을 바꾸면 결과가 달라진다.

```sql
SELECT * FROM bandoche.wafer_quality('INS-01', now() - interval '1 hour', now());
SELECT metric, opened_at, cleared_at FROM bandoche.alarms
WHERE equipment_id = 'INS-01' ORDER BY opened_at DESC LIMIT 10;
```

## 동작과 경계값

검사 시각 이하의 가장 최근 `effective_from`을 설비·항목별로 선택한다. `INS-01`에 등록된 기준이 없는 항목만 [시연 기본값](process-criteria.md)을 추가한다. 기준 변경은 기존 행을 덮어쓰지 않고 새 버전을 추가한다. 과거 판정에는 당시 `threshold_id`가 남는다.

| 항목 | 계산 | 정상 | 주의 | 위험 |
| --- | --- | --- | --- | --- |
| `thickness_um` | 다섯 지점 평균과 775 µm의 차이(절댓값) | ≤ 5 | 5 초과 10 이하 | > 10 |
| `ttv_um` | 다섯 지점의 최대−최소(µm) | ≤ 4 | 4 초과 6 이하 | > 6 |

설비·항목마다 주의 또는 위험이 시작되면 알람 1건이 열린다. 등급이 바뀌어도 같은 알람에 검사별 판정이 쌓이고 정상으로 돌아오면 해제 시각을 기록한다. 5점 결측, 유효하지 않은 값, 단위 오류나 요약값 불일치는 해당 항목을 `pending`으로 처리한다. 적용 기준이 없으면 해당 판정 행이 없다. 두 상황 모두 알람을 해제하지 않는다.

## 화면 담당자용 조회

| 요청 | 용도 |
| --- | --- |
| `/api/processes?view=history&equipment_id=INS-01&limit=20` | 검사별 `assessments`의 항목, 등급, 기준 버전, 알람 ID |
| `/api/processes?view=alarms&process=wafer` | 발생·해제 시각과 마지막 이상 등급 |
| `/api/processes?view=thresholds&equipment_id=INS-01` | 기준값과 적용 시각 |
| `/api/wafers?wafer_id=WF6-202612230900-01` | 예시 번호를 실제 번호로 바꿔 절단·연마 신호와 검사 결과 조회 |
| `/api/wafers?view=quality&equipment_id=INS-01&from=2026-12-23T09:00Z&to=2026-12-23T09:30Z` | 해당 설비와 기간의 불량률 |

`quality`의 `equipment_id`, `from`, `to`는 선택 항목이다. 생략하면 보관 중인 전체 웨이퍼 검사에서 집계한다. 시간대가 있는 시각으로 시작 포함·종료 제외 구간을 지정한다. `limit`이나 단건 `wafer_id`는 불량률 요청에 사용할 수 없다.

```json
{"source":"supabase","view":"quality","items":[{"inspected":10,"defective":4,"defect_rate_pct":40}]}
```

두 항목의 판정이 모두 완료된 웨이퍼만 분모에 포함한다. 하나라도 위험이면 불량 한 장이며 주의만 있으면 불량에 포함하지 않는다. 검사 완료가 0장이면 비율은 `null`이다. 화면에는 `—`로 표시한다.

## 검증

검증 DB에서만 [판정 테스트 SQL](../supabase/tests/wafer_quality.sql)을 실행한다. 공통 스키마만 확인하는 `process_data.sql`은 초기 기준과 충돌하지 않도록 #6·#7 설치 전에 실행한다.

아래 명령은 운영 DB에 접속하지 않는다. PGlite 테스트는 예약 등록만 모의 처리하고 실제 생성·판정·정리 SQL과 조회 코드를 실행한다.

```sh
npm ci
npm test
npm install --no-save --package-lock=false @electric-sql/pglite@0.6.4
node --test test/wafer.pglite.cjs
```

격리 DB에서 하루치 2,880개 구간을 생성했을 때 웨이퍼 측정·작업·투입·판정·알람 테이블과 인덱스의 증가분은 약 1.6 MB였다. 단순 환산하면 90일 약 143 MB다. 기존 라인·산화 데이터와 예약 로그는 별도이며 실제 사용량은 운영 DB에서 확인한다.
