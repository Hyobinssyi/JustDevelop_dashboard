# LOT 흐름: 웨이퍼 제조 → 산화 → 포토 → 식각 → 증착 → CMP · #22

같은 LOT ID(`WF6-YYYYMMDDHHMI`)와 웨이퍼 번호가 웨이퍼 제조에서 CMP까지 이어진다. 번호의 시각은 한국 시간이다. `20261223130000` 실행 전에 만든 번호는 UTC로 남아 있다. DB의 측정 시각은 모두 UTC다. 수치와 규칙은 시연용이며 팀 검토가 필요하다.

## 진입·통과 조건

| 공정 | 진입 | 통과 | 중지 |
| --- | --- | --- | --- |
| 웨이퍼 제조 | 생성기가 30분마다 LOT(10장)를 시작 | 30분 구간이 끝났을 때 두께·TTV에 위험이 없는 웨이퍼가 3장 이상 | 통과 웨이퍼가 3장 미만 |
| 산화 | 웨이퍼를 통과한 LOT. 통과한 웨이퍼만 투입하고 처음·가운데·끝 장을 검사 | 온도·위치별 두께·비균일도에 위험이 없음 | 위험 판정이 하나라도 있음 |
| 포토·식각·증착·CMP | 앞 공정을 통과한 LOT. 산화에 실린 웨이퍼를 그대로 투입 | 대표 검사가 정상 또는 주의 | 대표 검사가 위험 |

- 위험 웨이퍼는 LOT에서 빠진다. 주의는 통과한다.
- 산화는 10분 배치마다 가장 오래 기다린 LOT 하나를 받는다. LOT가 30분마다 나오므로 대기 LOT가 없으면 확산로는 쉰다.
- 시나리오는 LOT 시각으로 정해져 같은 입력이면 같은 결과가 나온다. LOT 5개 중 1개는 웨이퍼에서, 2개는 산화에서 중지되고 2개는 통과한다.
- 산화를 통과한 2개 중 1개는 CMP까지 통과한다. 나머지 1개는 포토 → 식각 → 증착 → CMP 순서로 돌아가며 한 공정에서 중지된다.

## 포토·식각·증착·CMP

공정마다 5분이다. 30초 간격으로 장비 조건을 9번 기록하고 마지막에 LOT 대표 검사를 한 번 한다. 목표와의 차이로 판정하고 경계값은 낮은 등급에 포함한다. 장비 조건은 원인 추적용이라 판정하지 않는다.

| 공정 | 설비 | 장비 조건 | 검사 항목 | 목표 | 정상 | 주의 |
| --- | --- | --- | --- | --- | --- | --- |
| 포토 `photo` | PHO-01 | 노광량 `exposure_mj_cm2` | 선폭 `cd_nm` | 90 nm | ±4 | ±8 |
| 식각 `etch` | ETC-01 | 고주파 전력 `rf_power_w` | 식각 깊이 `etch_depth_nm` | 300 nm | ±10 | ±20 |
| 증착 `deposition` | DEP-01 | 챔버 온도 `chamber_temp_c` | 막 두께 `film_thickness_nm` | 500 nm | ±15 | ±30 |
| CMP `cmp` | CMP-01 | 연마 압력 `polish_pressure_kpa` | 남은 막 두께 `remaining_thickness_nm` | 400 nm | ±15 | ±30 |

- 앞 공정의 마지막 검사가 판정되지 않았거나 판정 대기가 있으면 다음 공정에 투입하지 않는다. 6시간 넘게 투입되지 않은 LOT는 더 이상 투입하지 않는다.
- 판정에는 작업 시작 시각에 유효한 기준을 쓴다. 이 네 공정의 기준 수정 화면은 아직 없다.
- 종합현황의 네 라인은 최근 24시간 LOT 통과율과 대표 검사값을 같은 LOT 기록에서 읽는다.

## 조회

`GET /api/processes?view=lots` (`process`, `equipment_id`, `lot_id`, `limit` 선택)

항목마다 `process`, `lot_id`, `status`(`running`, `passed`, `stopped`, `hold`), `stopped_at`, `reasons`(측정 항목, 값, 적용 기준과 버전, 측정 시각)를 돌려준다. 포토~CMP는 통과한 LOT도 `inspection`에 검사값과 적용 기준을 담는다. 종합 현황의 공정 카드, 산화 화면의 LOT 흐름 표, LOT 추적 화면(`#flow`)이 같은 조회를 쓴다.

## 팀장 설치 순서

SQL Editor에서 아직 실행하지 않은 파일을 순서대로 한 번씩 실행한다.

1. `20261223090700_wafer_quality.sql`
2. `20261223100000_oxidation.sql`
3. `20261223103000_wafer_admin.sql`
4. `20261223110000_oxidation_lot_flow.sql`
5. `20261223110500_wafer_lot_scenario.sql`
6. `20261223120000_photo_to_cmp.sql`
7. `20261223130000_korean_lot_id.sql`

설치 뒤 생성 작업이 돌고 있는지는 다음으로 확인한다.

```sql
SELECT j.jobname, d.status, d.start_time, d.return_message
FROM cron.job_run_details d JOIN cron.job j USING (jobid)
WHERE j.jobname IN ('fabscope-wafer-samples','fabscope-oxidation-samples','fabscope-lot-flow')
ORDER BY d.start_time DESC LIMIT 10;
```

## 종합현황 전환과 기존 기록 보존

1. 배포 후 `/api/processes?view=overview`의 `lots`와 `alarms`를 확인한다. 정상 LOT의 6개 통과와 중지 LOT의 후속 공정 미투입을 `view=lots&lot_id=...`로 대조한다. 포토~CMP의 최신 검사값과 시각을 종합현황에서도 확인한다.
2. 웨이퍼·산화·후속 공정의 예약 작업이 연속 성공하고 새 측정값이 저장되는지 확인한다. 운영 화면, 배포 검사, 기존 `/api/readings` 호출처의 전환을 확인한 뒤에만 운영 관리자 계정으로 아래 SQL을 실행한다.
3. 중단 직후와 다음 예약 시각 이후에 목업 테이블의 행 수와 최신 시각을 비교한다. 공정 작업은 계속 실행되고 종합현황은 갱신되어야 한다.

```sql
SELECT cron.alter_job(jobid, active := false)
FROM cron.job
WHERE jobname IN ('fabscope-samples', 'fabscope-cleanup')
  AND database = current_database() AND active;

SELECT jobname, active
FROM cron.job
WHERE jobname IN ('fabscope-samples', 'fabscope-cleanup',
                  'fabscope-wafer-samples', 'fabscope-oxidation-samples', 'fabscope-lot-flow');
SELECT count(*) AS retained_rows, max(measured_at) AS last_sample
FROM bandoche.demo_samples;
```

예약 작업을 비활성화하면 테이블의 기존 행이 보존된다. 복구가 필요하면 같은 작업을 `active := true`로 다시 켤 수 있다. [Supabase Cron 작업 관리](https://supabase.com/docs/guides/cron/quickstart#activate-deactivate-a-job)

## 검증

메모리 DB에서 하루치를 돌려 정상 LOT의 전 공정 통과, 공정별 중지, 재실행 결과 일치를 확인한다.

```sh
npm install --no-save --package-lock=false @electric-sql/pglite@0.6.4 playwright
node --test test/lot-flow.pglite.cjs
npm run build && node --test test/flow.browser.cjs
```

## 금속 배선과 층별 반복 (#37, #39)

새 마이그레이션 이후의 다음 30분 구간부터 투입된 LOT가 배선층을 3회 만든다. 웨이퍼 제조와 산화는 한 번씩 한다. 산화를 통과하면 각 층에서 **포토 → 식각 → 배리어 막 증착 → 구리 채우기 → CMP → 금속 배선 검사**를 순서대로 진행한다. 배선 공정의 순서는 구리 다마신 공정의 개념을 참고한 시연용 경로다. [Copper Damascene Electrodeposition](https://engineering.case.edu/sites/default/files/akolkar_reference_module_interfacechemelectrochem_2018.pdf)

- 같은 LOT 및 웨이퍼 ID로 이어 가고 공정 작업에 `layer_no`와 `total_layers`를 저장한다. 기존 LOT의 층 번호는 비어 있으며 기존 CMP 경로로 완료한다.
- 반복 경로의 배리어 막 두께 목표는 시연용 3 nm다. `CU-01`의 채움 전류는 참고값이다. `MET-01`은 배선 저항(Ω), 끊김(Open)·붙음(Short) 건수를 검사한다. 시연 기준은 저항 10 Ω에서 정상 ±2 Ω, 주의 ±4 Ω, 끊김·붙음 각각 0건이다. 위험이면 이후 층에 투입하지 않는다.
- `#metal`에서 LOT 및 층별 검사값과 추이를 확인한다. 끊김이 발생하면 같은 층의 CMP → 구리 채우기 → 배리어 막 증착 → 식각 → 포토 기록을 점검 후보로 보여 준다.
- 공정별 LOT 통과율에는 각 LOT의 최종 층 통과 또는 중지 판정 한 건만 포함한다. 앞 층을 통과하고 다음 층으로 진행 중인 LOT는 그 공정의 집계에서 대기 상태다.
- 팀 확인이 끝난 뒤에만 [금속 배선 마이그레이션](../supabase/migrations/20261229090252_metal_layer_flow.sql)을 기존 마이그레이션 다음에 적용한다. 기존 30초 LOT 예약 작업을 사용하며 다시 적용해도 층별 LOT 시작 기준이 바뀌지 않는다.
