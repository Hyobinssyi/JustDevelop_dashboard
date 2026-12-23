# 웨이퍼 설비·기준값 관리 · #9

`#manage` 메뉴에서 웨이퍼 설비, 공정 설명, 현재 기준과 이전 버전을 본다. 수치는 [판정 기준](process-criteria.md)의 가상 시연용 값이다.

## 팀장 설치 순서

1. [웨이퍼 판정 SQL](../supabase/migrations/20261223090700_wafer_quality.sql)까지 설치한 Supabase의 SQL Editor에서 [저장 함수 SQL](../supabase/migrations/20261223103000_wafer_admin.sql)을 실행한다. 병합과 배포만으로는 실행되지 않는다.
2. Vercel에 `ADMIN_TOKEN`이 없으면 등록하고 재배포한다. [산화 저장](oxidation.md)과 같은 토큰을 쓴다. 없으면 저장만 꺼지고 조회는 동작한다.

## 저장

`POST /api/wafer-criteria`는 `X-Admin-Token` 헤더가 필요하다. 본문 예시는 다음과 같다. `ttv_um`은 목표값이 없다.

```json
{"equipment_id":"INS-01","metric":"thickness_um","target":775,"normal_limit":4,"warning_limit":8,"changed_by":"공정 담당자","reason":"편차 감소"}
```

- 성공하면 201과 새 버전 번호를 돌려준다. 기존 버전은 고치지 않는다.
- 새 기준은 저장한 뒤 검사하는 웨이퍼부터 적용된다. 이전 판정은 당시 기준을 유지한다.
- 오류: 토큰 불일치 401, 저장 꺼짐 403, 입력 오류 400, DB 오류 또는 저장 함수 미설치 503.
- 앱 계정에는 테이블 쓰기 권한 대신 `save_wafer_threshold` 함수의 실행 권한만 준다.
