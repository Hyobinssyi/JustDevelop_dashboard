# JustDevelop_dashboard

FabScope는 6개 반도체 공정을 연결한 LOT 시뮬레이션의 검사값, 통과율, 알람을 보여 줍니다. 브라우저는 `GET /api/processes?view=overview`를 호출하며, DB 비밀번호는 Vercel 서버에서만 사용합니다.

[운영 화면](https://justdevelop-dashboard.vercel.app) · [Vercel 프로젝트](https://vercel.com/hyobinssyi/justdevelop-dashboard)

`main`에 푸시하면 Vercel이 운영 환경 변수로 빌드하고 자동 배포합니다. 로컬 `.env`와 `.env.local`은 Git에서 제외됩니다.

## 팀장용 설정 순서

**Supabase 초기화 → 접속 주소 확인 → Vercel 환경 변수 등록 → 배포 및 검증** 순서로 진행합니다. 최초 배포 전에 표를 만들어야 합니다. 빌드는 DB에 접속해 데이터를 확인하지만 표를 만들지는 않습니다.

> **운영 DB 변경** Vercel CLI에서 `vercel link --scope hyobinssyi --project justdevelop-dashboard`로 연결한 뒤 `npm run db:sync`를 실행하면 로컬 `.env`의 `DATABASE_URL`을 운영 비밀값으로 등록하고 현재 작업 폴더를 배포합니다. `npm run db:watch`는 파일 변경 시 같은 작업을 반복합니다. 두 명령 모두 커밋 전 변경사항까지 배포하므로 일반 코드 배포에는 `main` 푸시를 사용하세요.

## 1. Supabase에 전용 계정과 공정 테이블 만들기

1. [Supabase 대시보드](https://supabase.com/dashboard)에서 팀 조직의 프로젝트를 만들거나 선택합니다. 이 저장소의 Vercel 함수 리전은 서울(`icn1`)입니다.
2. 프로젝트의 **SQL Editor → New query**에서 아래 SQL을 실행합니다. 새 프로젝트에서 한 번만 실행합니다. 이미 같은 이름의 계정이나 테이블이 있다면 먼저 기존 설정을 확인하세요. 초기 설정에는 과거 목업 조회용 테이블 생성이 포함됩니다.
3. 실행 결과에 한 번 표시되는 `app_password`를 팀장 비밀번호 관리자에 보관합니다. 이 값은 앱 전용 계정의 비밀번호입니다. 결과 화면이나 값을 저장소, 이슈, 채팅에 공유하지 마세요.

```sql
BEGIN;

CREATE SCHEMA IF NOT EXISTS bandoche;
CREATE TABLE bandoche.demo_samples (
  measured_at timestamptz PRIMARY KEY,
  readings jsonb NOT NULL CHECK (jsonb_array_length(readings) = 4)
);
ALTER TABLE bandoche.demo_samples ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE bandoche.demo_samples FROM PUBLIC, anon, authenticated;

-- 임의의 앱 비밀번호를 생성하고 이 트랜잭션 안에서만 보관합니다.
DO $$
DECLARE
  pw text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
BEGIN
  EXECUTE format('CREATE ROLE bandoche_app LOGIN NOINHERIT PASSWORD %L', pw);
  PERFORM set_config('bandoche.initial_password', pw, true);
END $$;

GRANT USAGE ON SCHEMA bandoche TO bandoche_app;
GRANT SELECT ON bandoche.demo_samples TO bandoche_app;
CREATE POLICY bandoche_demo_select ON bandoche.demo_samples
  FOR SELECT TO bandoche_app USING (true);

SELECT current_setting('bandoche.initial_password') AS app_password;
COMMIT;
```

앱 계정에는 조회 권한만 부여합니다. 새 DB에서는 [공정 테이블 SQL](supabase/migrations/20261223090000_process_data.sql)과 [웨이퍼 생성 SQL](supabase/migrations/20261223090600_wafer_samples.sql)을 순서대로 실행한 뒤 [나머지 LOT 흐름 SQL](docs/lot-flow.md#팀장-설치-순서)을 적용하세요. 기존 무작위 데이터와 예약 작업을 전환하는 절차도 [LOT 흐름 문서](docs/lot-flow.md#종합현황-전환과-기존-기록-보존)에서 확인할 수 있습니다.

## 2. DATABASE_URL과 로컬 .env 설정

Supabase 프로젝트의 **Connect → Transaction pooler**에서 호스트와 프로젝트 참조 ID를 확인합니다. 표시된 사용자명 `postgres.PROJECT_REF`에서 앞부분만 `bandoche_app`으로 바꾸고 1단계에서 생성한 비밀번호를 사용합니다. [Supabase 연결 방식 안내](https://supabase.com/docs/guides/database/connecting-to-postgres)

| 예시 항목 | 입력할 값 |
| --- | --- |
| `PROJECT_REF` | 팀 프로젝트의 참조 ID |
| `PASSWORD` | SQL 실행 결과의 `app_password` 원문 |
| `POOLER_HOST` | Connect에 표시된 전체 호스트명 |
| `6543` / `postgres` | 트랜잭션 풀러 포트 / 기본 DB 이름 |

프로젝트 루트의 [`.env.example`](.env.example)을 참고해 아래 한 줄을 `.env`에 작성합니다. **로컬 검증을 생략하면 PC에 비밀번호를 저장할 필요가 없습니다.**

```dotenv
DATABASE_URL=bandoche_app.PROJECT_REF:PASSWORD@POOLER_HOST:6543/postgres
```

`postgresql://` 접두사를 붙여도 됩니다. 직접 지정한 비밀번호에 예약 문자가 있다면 비밀번호 부분만 URL 인코딩합니다. 예를 들어 `@`는 `%40`, `#`은 `%23`, `/`는 `%2F`입니다. Supabase API 키나 관리자 비밀번호는 필요하지 않습니다.

### 선택 사항 · 로컬 연결 검사

Node.js 24에서 저장소 루트로 이동해 실행합니다. 마지막 명령은 실제 DB에서 최근 측정값을 조회합니다.

```sh
npm ci
git check-ignore -v .env
git ls-files -- .env
node --env-file=.env tools/build.js
```

`git check-ignore`에 `.gitignore` 규칙이 표시되고 `git ls-files` 결과가 비어 있어야 합니다. 마지막 명령에서 오류 없이 종료되면 DB 검사를 통과한 것입니다. 일반 `npm run build`는 로컬 `.env`를 자동으로 읽지 않습니다.

## 3. 팀 Vercel 프로젝트에 연결하기

1. [Vercel 새 프로젝트](https://vercel.com/new)에서 팀장 계정의 배포 팀을 선택하고 [Hyobinssyi/JustDevelop_dashboard](https://github.com/Hyobinssyi/JustDevelop_dashboard)를 **Import**합니다. 이미 연결했다면 해당 프로젝트의 **Settings → Environment Variables**로 이동합니다.
2. 저장소 루트에서 빌드합니다. Framework Preset은 **Other**, Node.js는 **24.x**를 사용합니다. [vercel.json](vercel.json)에 빌드 명령 `npm run build`와 출력 폴더 `dist`가 지정되어 있습니다. 운영 브랜치는 `main`으로 확인합니다.
3. **Environment Variables**에 아래 값을 추가합니다. 비밀값 옵션이 표시되면 **Sensitive** 또는 **Secret**을 선택합니다.

   | 필드 | 입력값 |
   | --- | --- |
   | Name | `DATABASE_URL` |
   | Value | 2단계에서 완성한 접속 주소만 입력합니다. `DATABASE_URL=`과 따옴표는 제외합니다. |
   | Environment | `Production`만 선택합니다. 미리보기에서 DB가 필요하면 별도 테스트 DB를 사용합니다. |

4. 처음에는 **Deploy**를 누릅니다. 기존 프로젝트에서 값을 바꿨다면 **Deployments → 운영 배포 → Redeploy**를 실행합니다. 이 Mac의 자동 감시 서비스는 `.env`가 바뀌면 현재 운영 버전을 새 접속 주소로 재배포합니다. [Vercel 환경 변수 안내](https://vercel.com/docs/environment-variables)

## 4. 운영 연결 확인

- 배포 상태가 **Ready**가 되면 운영 도메인의 `/api/processes?view=overview`를 엽니다. HTTP 200과 함께 `"source": "supabase"`, `"view": "overview"`, `items[0]`의 집계 기간과 LOT·알람 기록이 반환되어야 합니다.
- 운영 화면 상단에서 **Supabase · LOT 시뮬레이션**을 확인합니다. 공정별 최근 검사값과 LOT ID를 [LOT 상세 조회](docs/lot-flow.md#조회)와 대조합니다.

| 증상 | 확인할 내용 |
| --- | --- |
| HTTP 503 · `not_configured` | 운영 프로젝트에 `DATABASE_URL`을 등록하고 재배포했는지 확인합니다. |
| 빌드 중 `Database check failed` 또는 HTTP 503 · `database_unavailable` | 프로젝트 ID, 풀러 호스트와 포트, 앱 계정 비밀번호, 표와 정책을 확인한 뒤 2단계의 로컬 검사를 실행합니다. |
| HTTP 404 · `/api/processes` | Vercel의 루트가 저장소 최상위이고 [서버 함수](api/processes.js)가 배포에 포함됐는지 확인합니다. |

## 팀원용 오프라인 실행

`index.html`을 직접 열면 웨이퍼·산화 예시 화면을 확인할 수 있습니다. 종합현황의 LOT 집계와 알람 이력은 배포 주소에서 표시됩니다. 테스트와 정적 빌드에는 Node.js 24와 npm을 사용합니다.

```sh
npm ci
npm test
npm run build
```

서버는 [Supabase CLI의 공개 루트 인증서](https://github.com/supabase/cli/tree/develop/apps/cli/src/command-internal/supabase-ca-templates)를 사용해 DB 연결을 검증합니다.
