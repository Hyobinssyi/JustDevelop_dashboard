# 산화 공정 · #10~#13

수치는 [판정 기준](process-criteria.md)의 가상 시연용 값이다.

## 팀장 설치 순서

1. [30초 예약 작업](../supabase/migrations/20261222153000_fabscope_cron.sql)과 [공정 테이블](../supabase/migrations/20261223090000_process_data.sql)이 설치된 Supabase를 선택한다.
2. SQL Editor에서 [산화 SQL](../supabase/migrations/20261223100000_oxidation.sql)을 실행한다. 병합과 배포만으로는 실행되지 않는다.
3. 기준값과 설비 정보를 화면에서 저장하려면 Vercel에 `ADMIN_TOKEN`(긴 임의 문자열, Sensitive)을 등록하고 재배포한다. 없으면 저장 기능이 꺼진다.

[검증 SQL](../supabase/tests/oxidation.sql)은 판정 예시, 알람 해제, 중복 방지, 권한, 보관 정리를 확인하고 모두 롤백한다.

## 생성과 판정

- `fabscope-oxidation-samples`가 30초마다 FUR-01, FUR-02의 10분 배치(승온·유지·냉각·검사)를 기록한다. 처음에는 최근 2시간을 채운다. 배치와 웨이퍼 번호는 `OX10-`으로 시작한다. #6의 웨이퍼 번호와는 아직 연결하지 않는다.
- `bandoche.assess_oxidation`이 유지 온도, 위치별 막 두께, 비균일도를 배치 시작 시각의 기준으로 판정해 `assessments`와 `alarms`에 저장한다.
- `fabscope-oxidation-prune`이 90일이 지난 `OX10-` 기록을 정리한다.

## API

측정 이력과 알람은 [공통 API](process-api.md)를 쓴다. `GET /api/oxidation`은 산화 설비 정보와 현재 기준값을 돌려준다. `POST /api/oxidation`은 `X-Admin-Token` 헤더가 필요하며 본문의 `type`이 `criteria` 또는 `equipment`이다.

## 공통 원칙의 예외

웹 계정은 테이블을 조회만 한다는 원칙을 유지하되, 저장을 위해 `save_oxidation_threshold`(새 버전 추가)와 `save_oxidation_equipment`(산화 설비의 이름·설명 수정) 두 함수의 실행 권한만 추가했다.
