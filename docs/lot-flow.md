# LOT 흐름: 웨이퍼 제조 → 산화 · #22

같은 LOT ID(`WF6-YYYYMMDDHHMI`)와 웨이퍼 번호가 웨이퍼 제조에서 산화까지 이어진다. 이 문서는 #22 중 두 공정만 다룬다. 포토·식각·증착·CMP는 포함하지 않는다. 수치와 규칙은 시연용이며 팀 검토가 필요하다.

## 진입·통과 조건

| 공정 | 진입 | 통과 | 중지 |
| --- | --- | --- | --- |
| 웨이퍼 제조 | 생성기가 30분마다 LOT(10장)를 시작 | 30분 구간이 끝났을 때 두께·TTV에 위험이 없는 웨이퍼가 3장 이상 | 통과 웨이퍼가 3장 미만 |
| 산화 | 웨이퍼를 통과한 LOT. 통과한 웨이퍼만 투입하고 처음·가운데·끝 장을 검사 | 온도·위치별 두께·비균일도에 위험이 없음 | 위험 판정이 하나라도 있음 |

- 위험 웨이퍼는 LOT에서 빠진다. 주의는 통과한다.
- 산화는 10분 배치마다 가장 오래 기다린 LOT 하나를 받는다. LOT가 30분마다 나오므로 대기 LOT가 없으면 확산로는 쉰다.
- 시나리오는 LOT 시각으로 정해져 같은 입력이면 같은 결과가 나온다. LOT 5개 중 1개는 웨이퍼에서, 2개는 산화에서 중지되고 2개는 통과한다.

## 조회

`GET /api/processes?view=lots` (`process`, `equipment_id`, `lot_id`, `limit` 선택)

항목마다 `process`, `lot_id`, `status`(`running`, `passed`, `stopped`, `hold`), `stopped_at`, `reasons`(측정 항목, 값, 적용 기준과 버전, 측정 시각)를 돌려준다. 종합 현황의 웨이퍼·산화 카드와 산화 화면의 LOT 흐름 표가 같은 조회를 쓴다.

## 팀장 설치 순서

SQL Editor에서 아직 실행하지 않은 파일을 순서대로 한 번씩 실행한다.

1. `20261223090700_wafer_quality.sql`
2. `20261223100000_oxidation.sql`
3. `20261223103000_wafer_admin.sql`
4. `20261223110000_oxidation_lot_flow.sql`
5. `20261223110500_wafer_lot_scenario.sql`

설치 뒤 생성 작업이 돌고 있는지는 다음으로 확인한다.

```sql
SELECT j.jobname, d.status, d.start_time, d.return_message
FROM cron.job_run_details d JOIN cron.job j USING (jobid)
WHERE j.jobname IN ('fabscope-wafer-samples','fabscope-oxidation-samples')
ORDER BY d.start_time DESC LIMIT 10;
```
