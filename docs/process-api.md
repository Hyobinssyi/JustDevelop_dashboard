# 공정 데이터 조회 · #3

[공정 데이터 구조](process-data.md)를 적용한 DB를 사용한다. 공정 화면과 종합현황은 `GET /api/processes`를 호출한다. 브라우저에는 DB 연결 정보가 필요 없다.

| 요청 예시 | items에 담기는 값 |
| --- | --- |
| `/api/processes` | 공정 코드와 이름 |
| `/api/processes?view=lot_routes` | 공정 경로 전환 시각과 배선 층수 |
| `/api/processes?view=overview` | 최근 24시간 집계에 쓰는 LOT 판정과 알람 스냅샷 한 건 |
| `/api/processes?view=lots&limit=500` | 공정별 LOT 상태와 대표 검사, 증착의 경우 두께 추세도 포함 |
| `/api/processes?view=equipment&process=wafer` | 웨이퍼 설비의 ID, 공정, 이름 |
| `/api/processes?view=latest&process=wafer` | 측정값이 있는 설비별 최신 행 한 건씩 |
| `/api/processes?view=history&equipment_id=INS-01&limit=20` | 측정 시각이 최근인 순으로 최대 20건 |
| `/api/processes?view=alarms&process=wafer` | 발생 시각이 최근인 순으로 알람과 마지막 이상 판정 |
| `/api/processes?view=thresholds&equipment_id=INS-01` | 설비·항목·방식별 기준 버전과 적용 시작 시각 |

## 화면에서 호출하기

```js
const query = new URLSearchParams({
  view: "history", process: "wafer", equipment_id: "INS-01",
  from: "2026-12-23T09:00:00+09:00", to: "2026-12-23T11:00:00+09:00", limit: "20"
});
const response = await fetch("/api/processes?" + query);
const data = await response.json();
if (!response.ok) throw new Error(data.error);
const chartRows = data.items.toReversed();
```

- `process`는 wafer, oxidation, implant, photo, etch, deposition, cmp, metal 중 하나다. 공정 목록 이외의 조회에는 `equipment_id`를 함께 쓸 수 있다.
- history와 alarms는 시작 포함, 종료 제외로 조회한다. 날짜와 시각에 시간대(Z 또는 +09:00 등)를 붙인다. 응답 시각은 UTC 기준이다. limit 기본값은 100이며 1~500이다.
- 조회 성공 시 HTTP 200이다. `items: []`는 신규 설비이거나 해당 조건의 기록이 없다는 뜻이다. 화면에 ‘측정 대기’로 표시한다. `null`인 항목은 0으로 변환하지 않는다.
- 단위는 측정 항목명과 기준표를 따른다. 알람의 `acknowledged_at`은 확인 시각이고 `cleared_at`은 해제 시각이다. 값이 없는 해제 시각은 진행 중임을 나타낸다.
- 요청 형식 오류는 400 invalid_query, GET 이외의 요청은 405 method_not_allowed, DB 설정 누락은 503 not_configured, 조회 실패는 503 database_unavailable로 응답한다. 오류 본문은 `{"error":"invalid_query"}` 형태다.

## 증착막 두께 추세

`view=lots` 목록에서 증착 행의 `trend_signal`은 이상 징후가 있으면 감지 사유(`reason`), 연속 변화 방향(`direction`), 최근 5회 평균(`average`), 목표 대비 차이(`deviation`), 허용 편차의 절반(`limit`)을 담는다. 상승은 `up`, 하락은 `down`이며 평균 조건만 해당하면 방향은 `null`이다. 징후가 없거나 표본이 부족하면 `trend_signal` 자체가 `null`이다. `lot_id`를 지정한 단건 추적에는 이 필드를 추가하지 않는다.

조회 결과 안에서 같은 설비와 기준의 대표 검사값을 시간순으로 비교한다. 위험과 미검사를 제외한 6개 값이 계속 증가하거나 감소하면 해당 시점에 표시한다. 최근 5회 평균이 목표에서 정상 허용 편차의 절반을 넘게 벗어나도 표시한다. 예를 들어 정상 범위가 500 ± 15 nm라면 평균이 492.5 nm 미만이거나 507.5 nm를 초과할 때다. 이 안내는 저장된 판정, LOT 상태, 알람 이력을 변경하지 않는다.

`#deposition` 화면에서 **추세 시연**을 누르면 마지막 여섯 값이 501 → 503 → 506 → 508 → 511 → 513 nm인 예시를 볼 수 있다. 시연 중에는 서버 갱신을 멈추고 브라우저 안에서만 예시를 사용한다. **시연 종료**를 누르면 원래 설비와 필터로 돌아가 조회를 재개한다.

## 종합현황 스냅샷

`view=overview`는 추가 인자를 받지 않는다. `items[0]`에 DB가 정한 집계 기준 시각 `as_of`, 시작 시각 `from_at`, 판정 완료 LOT 배열 `lots`, 해당 기간과 겹치는 `alarms`를 반환한다. 발생 후 해제되지 않은 알람은 집계 기간 전에 시작됐어도 포함된다.

`lots`에는 `(from_at, as_of]`에 판정한 공정별 LOT의 `process`, `lot_id`, `status`, `decided_at`, `inspection`이 담긴다. `inspection`의 검사값과 측정 시각은 LOT 상세와 동일하다. 공정 판정 통과율은 이 판정들의 `passed / (passed + stopped)`이며 LOT 한 개가 공정마다 한 건씩 집계된다.

LOT 완주율은 같은 `lots`에서 LOT 한 개를 한 번만 세어 `완주 / (완주 + 중지)`로 계산한다. 금속 배선의 마지막 층을 통과하면 완주이고, `layer_no`가 없는 이전 LOT는 CMP를 통과하면 완주다. 어느 쪽도 아닌 진행 중 LOT는 제외하며, 끝난 LOT가 없으면 0%가 아니라 판정 대기로 표시한다.

## LOT 경로 전환 시각

`view=lot_routes`에는 이온주입과 층별 배선의 `first_lot_at`이 담긴다. 배선에는 `total_layers`도 반환된다. LOT 추적은 웨이퍼 제조 시작 시각과 각 전환 시각을 비교해 아직 측정 기록이 없는 예정 단계를 표시한다.

[경로 조회 권한 마이그레이션](../supabase/migrations/20261230084607_lot_route_read_access.sql)은 운영 팀 확인 후 기존 경로 마이그레이션 다음에 적용한다. 서버 DB 역할에 전환 시각 열의 읽기 권한을 부여한다. 기존 측정값과 판정, 예약 작업, 경로 설정값은 유지된다. 설정 테이블이나 읽기 권한이 없는 환경에서는 응답에서 해당 경로가 빠진다.

## 배선 층과 LOT별 측정값

`view=lots`는 반복 공정을 `layer_no`와 `total_layers`로 구분하며, 기존 LOT의 두 필드는 `null`이다. 구리 채움 작업은 `metal_fill`, 배선 검사는 `metal`로 구분한다. 배선 검사는 `inspections`에 저항, 끊김, 붙음을 각각 반환한다. `reasons`에는 위험 판정이 담긴다.

`view=history&lot_id=...`는 같은 LOT의 측정 결과만 반환한다. 같은 층의 원인 점검 기록은 `layer_no`를 기준으로 조회한다.

## 응답 예시

공정 목록

```json
{"source":"supabase","view":"processes","items":[{"process":"wafer","name":"웨이퍼 제조"},{"process":"oxidation","name":"산화"}]}
```

검사 이력 예시에서 화면에 쓰는 필드를 발췌했다. 아래 값은 시험 데이터다. 기준 버전은 해당 검사에서 사용한 값이며 `assessments`가 비어 있으면 판정 대기다.

```json
{
  "source": "supabase",
  "view": "history",
  "items": [{
    "measurement_id": "1", "run_id": "1", "process": "wafer",
    "equipment_id": "INS-01", "stage": "inspect", "recovered": false,
    "lot_id": "DEMO-LOT", "wafer_id": "DEMO-W01",
    "measured_at": "2026-12-23T01:00:00.000Z",
    "points_um": [770, 774, 775, 776, 780], "thickness_um": 775, "ttv_um": 10,
    "assessments": [{
      "metric": "ttv_um", "version": 1, "threshold_id": "1",
      "level": "danger", "value": 10, "unit": "µm", "alarm_id": "1"
    }]
  }]
}
```
