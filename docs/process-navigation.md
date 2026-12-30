# 공정 메뉴와 공통 화면

주소 끝의 메뉴 이름으로 화면을 선택한다. `index.html#wafer`처럼 직접 열거나 브라우저의 뒤로 가기와 앞으로 가기를 사용할 수 있다.

| 메뉴 | 주소 | 현재 데이터 | 후속 작업 |
| --- | --- | --- | --- |
| 종합 현황 | `#overview` | LOT 완주율·공정 판정 통과율·최신 검사값 | [공통 API의 종합현황 스냅샷](process-api.md#종합현황-스냅샷) |
| 웨이퍼 제조 | `#wafer` | [DB 웨이퍼 데이터](wafer-quality.md), 파일로 직접 열면 [예시](../ui/wafer-data.js) | [#8](https://github.com/Hyobinssyi/JustDevelop_dashboard/issues/8) |
| 산화 | `#oxidation` | [DB 산화 데이터](oxidation.md), 파일로 직접 열면 건식 예시 | [#12](https://github.com/Hyobinssyi/JustDevelop_dashboard/issues/12) |
| 이온주입 | `#implant` | [면저항과 주입 깊이](lot-flow.md#이온주입-38). 기록이 없거나 파일로 직접 열면 시연 데이터 | — |
| 알람 이력 | `#alarms` | 6개 공정에서 저장한 알람 | 종합현황과 같은 스냅샷 |
| 설비 관리 | `#manage` | [웨이퍼 설비와 기준값](wafer-criteria.md). 연결할 수 없으면 기준 문서의 값 | 산화 기준은 산화 화면에서 관리 |

## 화면 확장

웨이퍼 제조는 `examples` 대신 아래의 선택 항목을 쓴다. 산화도 필요한 것만 골라 쓸 수 있다.

| 선택 항목 | 역할 |
| --- | --- |
| `load()`, `rows`, `status` | HTTP로 열었을 때 DB 값을 받아 오래된 순서의 `rows`와 연결 상태 `status`를 채운다. 행의 `levels`에 항목별 등급을 넣으면 표에서 강조한다 |
| `sample()` | 파일로 직접 열었을 때 쓸 행 전체를 돌려준다. 이 항목이 있으면 추가 영역을 표 위 `#process-view`에 그린다 |
| `render(view)` | 추가 영역을 그린다. `sample()`이 없으면 표 아래 `#process-detail`을 쓴다 |
| `item`, `detail(row)` | 표에 식별 번호 열을 추가하고 상세 창을 연다 |
| `pending`, `criteria()` | 판정 대기(3) 필터와 판정 기준 창을 제공한다 |

각 공정 파일은 제목, 표 이름, 카드에 쓸 세 항목(`columns`), 시간순 시연 값(`examples`)을 정의한다. 예시 행의 마지막 숫자는 정상 0, 주의 1, 위험 2 중 하나다. 화면 작동 확인용이며 불량 판정 로직을 포함하지 않는다.

- [공통 코드](../script.js)의 `metricCard`와 `chart`는 항목 정의와 오래된 순서의 행을 받는다. 각 항목의 `key`가 행의 값에 대응하며 `unit`, `digits`, `changeUnit`은 각각 표시 단위, 소수 자릿수, 변화량 단위다.
- `refreshExample`이 만드는 행의 예시는 `{at: new Date(), thickness_um: 775, ttv_um: 3.2, polish_pressure_kpa: 20, level: 0}`이다. 표 정렬과 필터는 카드 추이에 영향을 주지 않는다.
- 후속 작업에서 [#3 공정 API](https://github.com/Hyobinssyi/JustDevelop_dashboard/issues/3)를 연결할 때 각 공정 파일에서 응답을 변환한다. 기존 라인 수율과 온도를 두께로 사용하지 않는다. 측정값은 유한한 숫자로 검증하고 누락 시 판정 대기로 표시한다. 출처 표시와 오류 처리는 `renderFeedback`에서 실제 연결 상태에 맞춘다.

## 브라우저 검증

Node.js 24, Chrome, Playwright가 있는 개발 환경에서 다음 명령을 실행한다. Playwright가 없다면 `npm install --no-save --package-lock=false playwright`로 테스트용으로만 설치할 수 있다.

```sh
npm run build
node --test test/navigation.browser.cjs
```

브라우저 테스트는 빌드 결과와 모의 HTTP 응답을 사용한다. 실제 DB나 배포 권한은 필요 없다. 기존 서버 테스트는 `npm test`로 실행한다.
