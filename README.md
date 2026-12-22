# JustDevelop_dashboard

## FabScope 반도체 공정 대시보드

[운영 화면](https://bandoche-sigma.vercel.app) · [Vercel 프로젝트](https://vercel.com/sorryp/bandoche)

운영 화면은 네 라인의 가상 수율과 장비 온도를 Supabase PostgreSQL에서 가져옵니다.
화면 상단의 **Supabase · 가상 데이터** 표시로 연결을 확인할 수 있습니다.
실제 생산 장비에는 연결하지 않습니다. 로컬에서 `index.html`을 직접 열면 브라우저가 자체적으로 가상 데이터를 만듭니다.

## 팀 개발 시작하기

Node.js 24와 npm을 사용합니다. 저장소를 복제한 폴더에서 `npm ci`, `npm test`, `npm run build` 순으로 실행합니다. 오프라인 화면을 확인할 때는 `index.html`을 직접 열면 됩니다. 이 과정에는 운영 DB 접속 정보가 필요하지 않습니다.

팀 저장소의 `main`은 기존 Vercel 운영 프로젝트에 연결되어 있지 않습니다. 운영 배포는 기존 저장소에서 관리합니다.

## 운영 DB 변경

1. 이 PC에서 재시작 후 처음 사용하는 경우 PowerShell에서 아래 명령을 실행하고 창을 열어 둡니다.

   ```powershell
   Set-Location -LiteralPath 'D:\반도체'
   npm run db:watch
   ```

2. 이 폴더의 `.env`에서 `DATABASE_URL` 한 줄만 수정하고 저장합니다.

   ```dotenv
   DATABASE_URL=아이디:비밀번호@서버주소:포트/DB이름
   ```

   Supabase의 **Connect → Transaction pooler** 주소를 사용합니다. `postgresql://`과 `postgres://` 접두사도 지원합니다. 비밀번호에 포함된 `@`, `#`, `/` 등의 예약 문자는 URL 인코딩합니다. 예를 들어 `@`는 `%40`으로 씁니다.

3. `.bandoche/status.txt`에서 **운영 반영 및 검증 완료**를 확인합니다. 재배포를 마친 뒤 화면의 **새로고침**을 누르거나 30초 자동 갱신을 기다립니다.

감시 프로그램은 1초 간격으로 파일 변경을 확인합니다. 새 DB에 접속해 전용 테이블을 확인한 뒤 Vercel의 `sorryp/bandoche` 운영 환경에 `DATABASE_URL`만 비밀값으로 등록합니다. 현재 운영 중인 소스를 다시 배포하고 API 응답과 새 DB의 최신 값을 비교합니다. 환경 변수 교체에 Git 커밋은 필요하지 않습니다.

연결 검사에 실패하면 Vercel에 새 값을 보내지 않습니다. 등록 후 빌드에 실패하면 기존 배포가 유지되지만 다음 배포에 사용될 환경 변수는 변경됐을 수 있으므로 올바른 값으로 다시 저장합니다. 비밀번호를 포함한 접속 주소는 로그나 Git에 남기지 않습니다.

- 감시 종료는 `npm run db:stop` 또는 실행 창에서 Ctrl+C를 사용합니다.
- 감시가 꺼져 있을 때 한 번만 적용하려면 `npm run db:sync`를 실행합니다.
- PC가 꺼져 있어도 배포된 서비스와 DB는 독립적으로 동작합니다. 로그인 시 자동 실행은 등록하지 않습니다.

## 데이터와 권한

`GET /api/readings`는 최근 30초 간격의 20개 측정값을 반환합니다. 서버에서 빈 시점의 가상 데이터를 생성하고 `bandoche.demo_samples`에 넣습니다. 동일 시점의 여러 요청은 같은 값을 공유합니다. 외부 요청에서 측정값을 입력받지 않습니다.

기본 DB에서는 전용 계정에 해당 표의 조회와 추가 권한만 부여했습니다. **새 DB로 변경하면** 감시 프로그램이 최초 연결 시 전용 스키마와 표를 생성하므로 생성 권한이 필요합니다. 이미 만들어진 경우에는 스키마 사용, 표 조회와 추가, 해당 RLS 권한만 필요합니다. 대시보드와 조회 API는 공개되어 있으므로 시연용 데이터만 사용합니다.

## 개발

운영 관리자는 새 PC에서 `.env.example`을 `.env`로 복사해 연결 주소를 설정합니다. 운영 동기화에는 npm으로 전역 설치한 Vercel CLI, `vercel login`, `vercel link --project bandoche --scope sorryp`가 필요합니다.

- `npm test`는 접속 주소 처리, 측정값 공유, 오류 응답을 검사합니다.
- `npm run build`는 세 정적 파일만 `dist`에 복사합니다. 서버 함수는 `api/readings.js`입니다.
- 운영 빌드는 DB 연결을 검사합니다.
- `git check-ignore -v .env`로 제외 규칙을 확인합니다. `git ls-files -- .env` 결과는 비어 있어야 합니다.

서버는 인증서를 검증하며 [Supabase CLI의 공개 루트 인증서](https://github.com/supabase/cli/tree/develop/apps/cli/src/command-internal/supabase-ca-templates)를 사용합니다.
