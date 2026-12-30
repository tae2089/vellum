# Vellum 개발 가이드 (Development Guidelines)

이 문서는 Vellum 프로젝트의 목표, 아키텍처 원칙, 계층별 책임, 테스트 기준(DoD), 그리고 작업 워크플로우를 정의합니다. 기술 아키텍처 상세는 [ARCHITECTURE.md](./ARCHITECTURE.md)를 참고하세요.

---

## 1. 프로젝트 목표 및 범위 정책

- **1차 목표**: 개인 오픈소스(MIT) 멀티 프레임워크 웹 문서 뷰어 SDK **Vellum**.
- **우선순위**: 공개 저장소 기반으로 실용적인 사용성과 빠른 검증을 우선하며, GitHub Actions 무료 CI 한도를 고려해 경량·명확한 검증 파이프라인을 유지합니다.
- **확장성**: 패키지 경계(`@vellum-sdk/core`, `@vellum-sdk/ui`, `@vellum-sdk/react`, `@vellum-sdk/vue`, `@vellum-sdk/angular`, `@vellum-sdk/svelte`)와 공개 API 인터페이스를 깔끔하게 유지합니다.

---

## 2. 엔진 실행 및 스레딩 원칙

- **실행 모델**: **전용 Web Worker 내 듀얼 WASM (`pdfium.wasm` + `vellum_core.wasm`) + Transferable / `SharedArrayBuffer`**.
- **메인 스레드 보호**: PDFium 렌더링·파싱·검색 등 무거운 WASM 연산을 메인 스레드에서 동기적으로 호출하지 않습니다. UI 블로킹을 방지하기 위해 모든 WASM 호출은 전용 Web Worker 브릿지를 통해 비동기로 통신합니다.
- **호스트 보안 헤더**: `SharedArrayBuffer` 사용을 위해 호스트 앱은 아래 헤더를 제공해야 합니다.

  ```http
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
  ```
- **진단**: `@vellum-sdk/core`는 시작 시 `self.crossOriginIsolated`를 확인하고 헤더가 누락된 경우 명확한 오류 메시지를 제공합니다.

---

## 3. 계층별 책임 경계

| 계층                | 경로                                       | 책임                                                                                            | 금지 사항                              |
| ------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------- | -------------------------------------- |
| **Rust 코어 / FFI** | `crates/vellum-core`, `crates/vellum-wasm` | 도메인 IR(Document/Page/Annotation), XFDF/JSON 직렬화, Command/Undo-Redo 스택, 검색/인덱싱 로직 | 브라우저 DOM/UI 의존 코드              |
| **C++ 브릿지**      | `native/pdfium_bridge.cpp`                 | PDFium(`FPDF_*`) 호출과 Rust staticlib을 잇는 얇은 FFI 래퍼                                     | 복잡한 도메인 상태/비즈니스 로직 누적  |
| **Headless SDK**    | `packages/core` (`@vellum-sdk/core`)       | `VellumEngine`, `DocumentAdapter`, 전용 Web Worker 브릿지, 뷰포트/상태 관리, COOP/COEP 검사     | 특정 UI 프레임워크(React/Vue/Lit) 의존 |
| **UI 컴포넌트**     | `packages/ui` (`@vellum-sdk/ui`)           | Lit Shadow DOM `<vellum-viewer>` 컴포넌트, 슬롯/`::part()` 커스터마이징, 가상 스크롤 UI         | 엔진 내부 렌더링/파싱 로직 직접 구현   |
| **프레임워크 래퍼** | `packages/react`, `packages/vue`           | `<vellum-viewer>`의 props/events/ref를 각 프레임워크 방식으로 감싸는 얇은 어댑터                | 자체 뷰어 상태·비즈니스 로직 중복 구현 |

---

## 4. 개발 방식: 수직 슬라이스 (Vertical Slice)

- 모든 마일스톤은 **엔드투엔드(E2E)로 동작하는 수직 슬라이스** 단위로 진행합니다.
- Mock이나 임시 엔진으로 UI를 선행 구현하는 대신, **Phase 1에서 실제 PDFium + Rust WASM 빌드 → 전용 Web Worker 브릿지 → 브라우저 내 한글 PDF 렌더링 E2E**를 완전히 통과시킨 뒤 다음 단계로 넘어갑니다.
- 진행 순서: `Phase 1 → Phase 2 → Phase 3 → Phase 4 → Phase 5`
- **선행 Phase 완료 게이트**: 이전 Phase의 완료 기준(DoD)을 통과하기 전에는 다음 Phase 구현에 착수하지 않습니다.

> **Phase 1 HITL 기술 결정 기록 (Issue #3)**
>
> `bblanchon/pdfium-binaries` 최신 `pdfium-wasm.tgz`(PDFium 162) 검증 결과, 정적 라이브러리 `libpdfium.a`가 아닌 사전 링크된 단일 스레드 Emscripten 모듈(`pdfium.js` + `pdfium.wasm`, `_FPDF_*` export)로 배포됨을 확인했습니다. 이에 따라 **전용 Web Worker 내 듀얼 WASM(`pdfium.wasm` + Rust `vellum_core.wasm`)** 아키텍처로 확정했습니다(추후 멀티 워커 풀 병렬 렌더링 확장에 유리).

---

## 5. 작업 리듬 및 Git 워크플로우 (GitHub Issue 기반 Intent → Spec → Slice)

각 Phase 또는 주요 기능 단위는 Matt Pocock의 `grill-me` / `to-intent` / `to-spec` / `to-issues` 패턴을 참고한 아래 5단계 GitHub Issue 사이클을 따릅니다.

1. **요구사항 정리 (`/grill-me`)**: 모호한 설계 결정, 제약 조건, 트레이드오프를 인터뷰로 합의합니다.
2. **Intent 이슈 기록 (`[Intent]`)**: [intent.yml](../.github/ISSUE_TEMPLATE/intent.yml) 템플릿으로 `/grill-me` 결과(**왜 하는지(Why), Decision Log, 버린 대안, 제약 조건**)를 GitHub Issue에 보존합니다.
3. **Spec 이슈 작성 (`[Spec]`)**: [spec.yml](../.github/ISSUE_TEMPLATE/spec.yml) 템플릿으로 상위 Intent를 연결하고 **문제 정의, 범위/비범위(Non-Goals), 아키텍처 & 인터페이스 경계, 기술 리스크, 전체 완료 기준(Acceptance Criteria)**을 정의합니다.
4. **수직 슬라이스 분해 (`[Slice]`)**: [vertical-slice.yml](../.github/ISSUE_TEMPLATE/vertical-slice.yml) 템플릿으로 Spec을 **단일 PR / 단일 에이전트 세션 크기**의 Tracer-Bullet 수직 슬라이스 이슈들로 분해합니다. 각 이슈에 `Parent Spec`, 실행 모드(`AFK` / `HITL`), 선행 의존성(`Blocked by #N`), 할 일, 완료 조건(DoD)을 명시합니다.
5. **이슈 기반 브랜치 & PR**: **이슈 1개 = 기능 브랜치 1개 = PR 1개** 원칙으로 진행합니다.
   - 브랜치 예: `feat/issue-12-wasm-worker`
   - PR 본문에 `Closes #12` 연결
   - `pnpm verify` 및 관련 계층 테스트(CI) 통과 후 리뷰·머지
   - UI·렌더링·E2E 변경 PR은 orphan 브랜치 `pr-assets` (`https://raw.githubusercontent.com/tae2089/vellum/pr-assets/pr-<num>/<file>`)에 화면 캡처나 시연 영상을 업로드해 PR 본문에 인라인 첨부

---

## 6. 기계식 검증 (Mechanical Verification)

문서화된 계층 경계와 코드 품질 규칙이 사람·에이전트 실수로 무너지지 않도록, 아래 자동 검증을 로컬 통합 명령어(`pnpm verify`)와 GitHub Actions CI([ci.yml](../.github/workflows/ci.yml))에서 강제합니다.

| 항목                     | 명령어 / 설정                                             | 검증 내용                                                                                                                                                                                            |
| ------------------------ | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **통합 검증**            | `pnpm verify`                                             | 경계 검사 → TS 린트/포맷 → Rust 린트/포맷 → 타입 체크 → Rust 테스트 → 전체 빌드                                                                                                                      |
| **아키텍처 경계 · 규칙** | `pnpm verify:boundaries` (`scripts/check-boundaries.mjs`) | Rust 코어 DOM 금지, `@vellum-sdk/core` UI 의존 금지, UI/래퍼 직접 WASM/PDFium 호출 금지, 래퍼 얇은 계층 유지, Worker WASM 격리, 언어별 파일명(`kebab-case`/`snake_case`), 파일 크기 상한(`<= 400줄`) |
| **TS/JS/JSON 린트·포맷** | `pnpm lint:ts` / `pnpm format:ts` (`biome.json`)          | Biome 포맷 + 베스트 프랙티스(`noExplicitAny`, `useImportType`/`useExportType`, `noNonNullAssertion`, `useFilenamingConvention`, `useNamingConvention`, `noExcessiveCognitiveComplexity <= 18`)       |
| **Rust 린트·포맷**       | `pnpm lint:rust` (`Cargo.toml`, `rustfmt.toml`)           | `cargo fmt --all -- --check` + `cargo clippy --workspace --all-targets -- -D warnings` (`pedantic`, `unsafe_op_in_unsafe_fn`, `dbg_macro` deny, `unwrap_used` warn)                                  |
| **C++ 포맷**             | `.clang-format`                                           | Google 기반 C++17 스타일(4-space, ColumnLimit 100) — 에디터/Docker 빌드 일관성                                                                                                                       |
| **CI 게이트**            | `.github/workflows/ci.yml`                                | `main` 푸시 및 모든 PR에서 `pnpm verify` 자동 실행                                                                                                                                                   |

### Office XML 정규식 진단

테스트 파일명 규칙의 예외는 `scripts/custom-lint-exceptions.json`에 기록합니다. `fixture`는 경로를 뺀 소문자 파일명입니다. 같은 위치의 비교 대상이 다른 등록 파일로 바뀌면 새 위반과 쓰이지 않는 기존 예외를 함께 보고합니다.

`node scripts/custom-lint.mjs --diagnose-office-xml`로 Office 어댑터의 XML 추출 정규식 후보를 검토합니다. `--check-office-xml`로 같은 검사를 실행하면 후보 또는 사용되지 않는 예외가 남을 때 종료 코드 1을 반환합니다. 승인된 예외 목록은 두 명령 모두 `--reviewed-exceptions <파일>`로 지정합니다. 승인 기준과 기본 CI 적용 범위는 [#4314](https://github.com/tae2089/vellum/issues/4314)에서 확정합니다.

### UI 좌표 진단

`node scripts/custom-lint.mjs --diagnose-ui-coordinates`로 추적 중인 UI 소스를 검사합니다. 명령 뒤에 경로를 넘기면 해당 파일에서 같은 진단을 실행합니다. 진단에는 파일·행·열과 규칙 ID `ui-fixed-coordinate`가 포함됩니다. `--check-ui-coordinates`로 같은 검사를 실행하면 고정 좌표 후보가 남을 때 종료 코드 1을 반환합니다.

TypeScript의 표준 DOM 선언으로 확인되는 `clientX`·`clientY` 또는 `getBoundingClientRect()`의 위치를 0이 아닌 숫자와 직접 비교하는 후보를 보여 줍니다. 좌표를 같은 함수에서 한 번 대입한 변수도 검사합니다. 여기에는 포인터 좌표를 객체 구조 분해로 꺼내거나 이름을 바꿔 대입한 경우가 포함됩니다. 코드에서 타입을 확인할 수 없거나 동명 사용자 정의 필드가 함께 나타나는 경우는 진단 범위에서 제외합니다. 비교 기준은 실측한 DOM 위치나 크기에서 가져오고, 의도한 고정값은 해당 파일·위치, 규칙 ID, 근거, 관련 이슈를 남겨 검토합니다. 현재 진단은 검토용이며 CI 차단 범위는 [#4315](https://github.com/tae2089/vellum/issues/4315)에서 확정합니다.

### 코드 스타일 · 네이밍 · 폴더 구조 규칙

| 영역                        | 규칙                                                                                                                                         |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **TypeScript / JavaScript** | 파일명 `kebab-case` / 함수·변수 `camelCase` / 타입·클래스·컴포넌트 `PascalCase` / 상수 `CONSTANT_CASE`                                       |
| **Rust / C++**              | 파일명·함수·변수 `snake_case` / 타입·트레이트·구조체 `PascalCase`                                                                            |
| **파일 크기 상한**          | 모든 소스 파일 `400줄` 이하 (`scripts/check-boundaries.mjs` Rule 7에서 초과 시 차단)                                                         |
| **권장 폴더 구조**          | `packages/core/src/{adapters,worker,viewport,state}` · `packages/ui/src/{components,styles,controllers}` · `crates/vellum-core/src/<domain>` |

> **PR 기반 CI & `main` 브랜치 보호 설정**
>
> - PR 생성/업데이트 시 `.github/workflows/ci.yml`의 `verify` 잡이 자동 실행되며, 동일 PR에 새 커밋이 푸시되면 이전 실행은 자동 취소됩니다.
> - GitHub 저장소 연결 후 `Settings → Branches / Rulesets`에서 `main` 브랜치에 **PR 머지 필수** 및 **Required status check: `verify`**를 활성화하여 CI 미통과 머지를 차단하세요.

> **Worker 격리 규칙 참고**
>
> `packages/core/src/worker/` 디렉터리가 생성되면 `scripts/check-boundaries.mjs`는 자동으로 `worker/` 외부에서의 `vellum_engine.mjs` 참조를 차단합니다.

---

## 7. 테스트 전략 및 완료 기준 (Definition of Done)

각 Phase 및 기능 완료 시 아래 기준을 충족해야 합니다.

| 검증 계층              | 도구 / 명령어               | 대상 및 기준                                                                                    |
| ---------------------- | --------------------------- | ----------------------------------------------------------------------------------------------- |
| **기계식 검증 (통합)** | `pnpm verify`               | 아키텍처 경계, Biome, rustfmt/clippy, `typecheck`, `test:rust`, `build:all` 모두 통과           |
| **Rust 단위 테스트**   | `cargo test --workspace`    | `vellum-core` 도메인 IR, 직렬화(XFDF/JSON), 명령 스택 로직                                      |
| **SDK 단위 테스트**    | Vitest (`@vellum-sdk/core`) | 엔진 상태 전이, 어댑터 선택, Worker 메시지 프로토콜, 에러/COOP-COEP 진단                        |
| **E2E 테스트**         | Playwright                  | 주요 사용자 시나리오(Phase 1 한글 PDF 렌더링, Phase 2 검색, Phase 3 주석 등) 실제 브라우저 검증 |
| **타입 체크**          | `pnpm typecheck`            | 모노레포 전체 TypeScript 타입 오류 없음                                                         |
| **전체 빌드**          | `pnpm build:all`            | 모든 패키지(`packages/*`) 및 데모 앱(`apps/*`) 빌드 성공                                        |

- 새 기능이 추가될 때는 해당 계층의 핵심 테스트를 함께 추가합니다.
- Vitest/Playwright 설정이 아직 추가되기 전 단계에서는, 해당 Phase의 Spec에 테스트 도구 셋업 작업을 포함하여 도입합니다.

### React·Vue 데모 로그와 문서 정보 전달 확인 (#1377)

기본 데모는 로드 성공과 오류 상태만 콘솔에 기록합니다. 호스트의 `onDocumentLoad`는 원본 CustomEvent를 받으며 `event.detail`에서 DocumentInfo를 읽습니다.

1. `pnpm build:all`로 두 데모를 빌드합니다.
2. `pnpm exec playwright test tests/e2e/demo-logs.spec.ts tests/e2e/host-document-info.spec.ts`로 개발 서버에서 기본 출력과 호스트 콜백을 확인합니다.
3. 5173·5174 포트의 개발 서버가 종료된 상태에서 `pnpm exec playwright test --config playwright-demo-logs.config.ts`로 배포 빌드에도 같은 로그 검사를 실행합니다.

### 한글 입력기와 주석 삭제 키 수동 확인 (#1190, #1252)

Playwright의 [조합 입력 검사](../tests/e2e/annotation-ime.spec.ts)와 [키 반복 검사](../tests/e2e/annotation-key-repeat.spec.ts)는 브라우저 이벤트를 재현합니다. **실제 운영체제 한글 입력기 검증은 미실시**입니다. 아래 절차는 Chrome·Safari·Firefox에서 별도로 수행합니다.

1. React 데모에서 합성 문서 `tests/fixtures/acroform-sample.pdf`를 열고 주석 A와 B를 추가합니다. `viewer.getEngine()`의 `removeAnnotation`, `undo`, `redo`별 호출 횟수와 주석 수, 실행 취소·다시 실행 가능 여부를 확인합니다. 각 시험 전에 선택과 이력을 준비하고 횟수를 초기화합니다. 답글은 전송하지 않고 문서를 저장하지 않습니다. 입력 문자열과 이벤트 원문은 로그·캡처에 남기지 않습니다.
2. 댓글 패널의 주석 답글과 양식의 `applicant_name` 입력란에서 각각 한글 자모를 조합합니다. 매번 조합을 새로 시작해 `Delete`, `Backspace`, `Ctrl+Z`, `Ctrl+Shift+Z`를 하나씩 누릅니다. macOS에서는 `Cmd` 조합도 확인합니다. 조합 중 세 문서 명령은 모두 **0회**이고 주석 수와 이력이 유지되어야 합니다.
3. 조합을 확정하고 입력란 밖에서 주석 A를 선택합니다. 삭제 → 실행 취소 → 다시 실행 순으로 키를 한 번씩 누릅니다. 해당 명령만 매번 **1회** 실행되고 A가 삭제·복원·재삭제되는지 확인합니다.
4. A와 B를 다시 준비합니다. A를 선택해 삭제 키를 누른 채 B를 선택합니다. 자동 반복 중에는 A만 삭제되고 실행 취소 한 번으로 복원되어야 합니다. 별도 시도에서 키를 뗐다가 다시 눌러 B가 한 번만 삭제되는지 확인합니다. 두 삭제 키를 각각 시험합니다.
5. 두 입력란에서 조합 확정 후 커서를 글자 사이에 두고 삭제 키를 길게 누릅니다. 입력란 안의 글자만 반복 삭제되어야 합니다. 뷰어에 `read-only`를 설정한 뒤에는 문서에서 같은 키를 반복하거나 실행 취소·다시 실행을 눌러도 세 명령 모두 **0회**이고 주석 상태가 그대로여야 합니다.

---

## 8. WASM 바이너리 & 테스트 픽스처 정책

- **WASM 산출물 Git 커밋 금지**: PDFium이 링크된 `.wasm`/`.js`/`.mjs` 빌드 산출물(`packages/core/assets/wasm/`, `apps/demo-*/public/vellum-assets/wasm/`)은 `.gitignore`로 제외합니다.
- 로컬 개발 및 CI에서는 `pnpm build:wasm:docker` 또는 GitHub Releases 아티팩트 다운로드를 통해 WASM 엔진을 준비합니다.
- **테스트 픽스처**: Playwright E2E용 경량 PDF 픽스처(한글 폰트 포함, 저작권 문제 없는 파일)는 `tests/fixtures/`에서 관리합니다.

---

## 9. 에러 규약 & 다국어(i18n) 정책

- 모든 SDK 에러는 단순 `Error` 문자열 대신 **`VellumError`**([errors.ts](../packages/core/src/errors.ts))와 `VellumErrorCode`로 구조화합니다.
- 기본 메시지 번들(`ko` / `en`)은 [i18n.ts](../packages/core/src/i18n.ts)에서 제공하며, 호스트 앱은 `getMessages(locale, overrides)`로 문구를 확장·오버라이드할 수 있습니다.
- UI 및 에러 안내 문구를 새로 추가할 때는 `koMessages`와 `enMessages` 양쪽에 함께 추가합니다.

### 문서 보호 경고와 확인·취소 문구 검토 (#1103)

1. 새 경고와 관련 동작의 키를 `VellumUiMessages`, [한국어 번들](../packages/core/src/i18n-ko.ts), [영어 번들](../packages/core/src/i18n-en.ts)에 추가합니다. [번들 검사](../packages/core/tests/document-protection-i18n.test.ts)의 `PROTECTION_KEYS`에도 같은 키를 등록합니다. 키를 바꾸거나 제거할 때도 이 목록을 함께 갱신합니다.
2. `pnpm exec vitest run packages/core/tests/document-protection-i18n.test.ts`로 누락과 공백을 검사합니다. `{count}` 같은 치환 변수는 언어에 따라 순서를 바꿀 수 있지만 이름과 등장 횟수는 같아야 합니다. 실패하면 `ko.signedSaveConfirm`처럼 표시된 언어와 키로 해당 번들을 찾습니다. 테스트에는 기본 번들과 합성 문구만 사용하며 실제 문서나 사용자 입력은 넣지 않습니다.
3. 두 언어를 나란히 읽고 확인 시 바뀌는 대상과 범위, 되돌릴 수 있는지, 확인하지 못한 사항이 같은 의미인지 검토합니다. 서명된 문서 저장 시 기존 서명이 무효가 되는 점과 미적용 마스킹을 둔 채 저장하면 원문이 남는 점을 각각 명확히 안내해야 합니다.
4. 확인과 취소의 의미를 버튼 문구와 함께 검토합니다. 일괄 변경을 거절하면 변경 사항이 처리되지만, 확인 창에서 취소하면 이번 작업을 실행하지 않고 기존 편집 상태를 유지한다는 차이가 두 언어에서 분명해야 합니다.

### URL 문서의 분할 다운로드와 버전 확인 (#1201)

같은 URL에서 파일이 바뀌어도 서로 다른 버전의 조각이 섞이지 않도록 서버와 CDN의 `HEAD` 및 `GET` 응답을 함께 설정하세요. `HEAD`에는 `Accept-Ranges: bytes`, 전체 파일의 `Content-Length`, `"edition-7"`처럼 파일 내용이 달라질 때마다 바뀌는 강한 `ETag`를 보내세요. 각 `206 Partial Content` 응답에도 같은 검증 값과 실제 구간 및 전체 길이가 담긴 `Content-Range`가 필요합니다.

SDK는 [If-Range](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.5)에 강한 `ETag`를 우선 사용합니다. `ETag`가 없을 때는 [수정 시각을 검증 값으로 사용하는 조건](https://www.rfc-editor.org/rfc/rfc9110.html#section-8.8.2.2)을 고려해 `Last-Modified`와 전체 길이를 대조합니다. Vellum은 서버 간 시계 오차를 감안해 `HEAD` 응답에서 `Last-Modified`가 `Date`보다 최소 60초 앞선 경우에만 수정 시각을 사용합니다. `W/"edition-7"`처럼 약한 `ETag`가 있거나 사용할 수 있는 검증 값이 없으면 처음부터 전체 파일을 `GET`으로 받습니다.

다른 출처에서 문서를 제공한다면 뷰어의 출처를 허용하고, 사전 요청(`OPTIONS`)에서 `GET`·`HEAD`와 `Range`·`If-Range` 헤더를 허용하세요. 실제 응답에는 브라우저가 검증 값을 읽을 수 있도록 노출할 헤더를 지정합니다. 다음은 뷰어가 `https://viewer.example`인 경우의 예입니다.

```http
Access-Control-Allow-Origin: https://viewer.example
Access-Control-Allow-Methods: GET, HEAD
Access-Control-Allow-Headers: Range, If-Range
Access-Control-Expose-Headers: Accept-Ranges, Content-Range, Content-Length, ETag, Last-Modified, Date
```

파일이 바뀌면 서버는 `If-Range` 요청에 새 파일 전체를 `200 OK`로 반환해야 합니다. SDK는 문서 상태에 따라 다음과 같이 처리합니다.

- `RangeChunkReader`와 `ProgressivePdfLoader`는 전체 응답이 크기 검사를 통과하면 이전 조각을 버리고 해당 응답을 사용합니다. `206`에서 검증 값이 누락되거나 검증 값 또는 전체 길이가 달라지면 `FETCH_FAILED`로 읽기를 중단합니다.
- 일반 다운로드 경로인 `resolveDocumentSource`는 두 경우 모두 이전 조각을 버리고 조건 없는 전체 `GET`으로 다시 시작합니다.
- PDFium이 점진 로딩으로 이미 연 문서는 열 때의 버전을 유지합니다. `200` 전체 응답이라도 검증 값이 달라지거나 누락되면 기존 문서에 새 내용이 섞이지 않도록 `FETCH_FAILED`로 거부합니다. 새 버전을 사용하려면 문서를 다시 여세요.

### 로컬 파일 읽기 취소 (#1259)

`VellumEngine.load()`에 `AbortSignal`을 전달하면 URL 다운로드나 로컬 `File`·`Blob` 읽기를 취소할 수 있습니다. 로컬 파일은 8 MiB 이하면 한 번에 읽고, 8 MiB를 초과하면 기본 4 MiB씩 나눠 읽습니다. URL의 HTTP Range 요청에 쓰는 `rangeChunkSize`는 로컬 파일에 영향을 주지 않습니다.

읽기 중에 `abort()`를 호출해도 브라우저가 이미 시작한 `arrayBuffer()` 작업은 끝까지 실행될 수 있습니다. 엔진은 늦게 도착한 결과를 버리고 다음 조각을 읽지 않습니다. 취소 이후에는 `onProgress`로 진행률이나 완료를 알리지 않으며 해당 문서를 열지 않습니다. 호스트 앱은 기존 읽기 작업이 끝나길 기다리지 않고 새 파일을 열 수 있습니다.

로컬 파일을 읽는 도중 인수 없이 `abort()`를 호출하면 `await engine.load(...)`에서 코드가 `DOCUMENT_OPEN_FAILED`인 `VellumError`가 발생합니다. 호스트가 `abort(reason)`에 `VellumError`를 전달하면 엔진은 그 오류를 그대로 던집니다. 파일을 선택할 때마다 아래 함수를 호출하면 이전 요청의 취소와 실제 열기 실패를 구분할 수 있습니다.

```ts
import { VellumEngine, VellumError } from "@vellum-sdk/core";

const engine = new VellumEngine();
let active: AbortController | undefined;

async function openFile(file: File) {
  active?.abort();
  const request = new AbortController();
  active = request;
  try {
    return await engine.load(file, { signal: request.signal });
  } catch (error) {
    if (
      request.signal.aborted &&
      error instanceof VellumError &&
      error.code === "DOCUMENT_OPEN_FAILED"
    ) {
      return;
    }
    throw error;
  } finally {
    if (active === request) active = undefined;
  }
}
```

### 뷰어 재연결과 편집 내용 복구 (#1264)

같은 작업 안에서 `<vellum-viewer>` 요소를 DOM에서 분리했다가 동기적으로 다시 붙이면 기존 엔진을 유지합니다. 나중에 같은 요소를 다시 연결하면 뷰어는 메모리에 보관한 PDF의 쪽 편집 내용과 마지막 화면 상태(쪽, 배율, 회전)를 복원합니다. 분리 중 `src`가 바뀌면 새 문서를 우선합니다.

복구 과정에서 서명 무효화를 자동으로 허용하거나 문서 보호 제한을 완화하지 않습니다. 편집 내용을 복원하지 못하면 `viewer-error` 이벤트의 `detail.code`는 `PAGE_OPERATION_FAILED`이고 `detail.message`는 현재 언어의 `ui.reconnectEditsLost` 문구입니다.

**영구 저장이 필요하면** 호스트 앱에서 DOM 분리 전에 `await viewer.saveDocument()`로 저장이 끝날 때까지 기다리고, 반환된 PDF 바이트를 파일이나 서버에 저장하세요. 메모리에 보관한 복구 정보는 페이지를 새로 고치거나 닫으면 사라집니다.

### 분할 보기와 탭 전환 시 편집본 보관 (#1359, #1809)

같은 탭을 두 창에 열고 기본 창에서만 편집하면 분할 보기를 끝내도 기본 창의 내용이 유지됩니다. 보조 창에서만 편집하면 그 내용이 기본 창에 이어서 표시됩니다. 두 창에서 서로 다르게 편집하면 기본 창의 내용은 기존 탭에 두고, 보조 창의 내용은 제목 끝에 ‘보조 창 편집본’이 붙은 별도 탭에 보관합니다. 문서나 주석을 보관하지 못하면 전환이 중단되므로 현재 창을 닫기 전에 다시 시도하세요. 일부 주석을 복원하지 못하면 편집이 일시적으로 차단됩니다. 다른 탭으로 전환한 뒤 해당 탭을 다시 선택하세요. 탭의 편집본은 메모리에만 보관되므로 영구 보존하려면 각 편집본을 따로 저장하세요.

---

## 10. 커밋 컨벤션 (Conventional Commits)

공개 저장소의 히스토리 가독성과 추후 릴리즈 노트 자동화를 위해 Conventional Commits를 사용합니다.

- 형식: `<type>(<scope>): <subject>`
- `<type>`: `feat`, `fix`, `refactor`, `docs`, `test`, `ci`, `chore`, `perf`, `build`
- `<scope>` (선택): `core`, `ui`, `react`, `vue`, `rust`, `wasm`, `native`, `ci`, `docs`
- 예: `feat(core): add dedicated web worker bridge`, `fix(ui): clamp page input range`

---

## 11. 지원 브라우저 & 성능·메모리 기준

- **지원 브라우저 (Evergreen 최신 버전)**: **Chrome, Safari, Firefox**
  - Playwright E2E 검증 엔진: `chromium`, `webkit`, `firefox`
  - 참고: Microsoft Edge는 Chromium 기반이므로 Chrome과 동일 엔진으로 동작합니다.
- **성능 및 메모리 기준**:
  - 모든 무거운 WASM 연산은 전용 Web Worker에서 비동기로 실행하여 메인 스레드 UI 블로킹을 방지합니다.
  - 대용량 문서(100페이지+) 렌더링 시 뷰포트 밖 페이지 캔버스는 **LRU 캐시 상한(최대 12~16페이지)**을 초과하면 해제하여 메모리 폭주를 방지합니다.
  - WASM 초기화 완료 후 일반 문서 첫 페이지 렌더 시간은 `< 300ms`를 목표로 합니다.

### 고대비 모드의 문서 변경 확인 (#1120)

**자동 검사**는 `pnpm exec playwright test tests/e2e/high-contrast-confirmation.spec.ts tests/e2e/confirmation-lifecycle.spec.ts`로 실행합니다. 합성 PDF를 열고 쪽 삭제와 검색 결과 일괄 삭제를 각각 키보드로 실행합니다. 한·영 제목과 버튼 이름, 대상 수, 초점 테두리, Tab과 Shift+Tab 순환, 취소 시 초점 복귀와 본문·주석·이력 보존을 검사합니다. 확인 후에는 지정한 작업만 한 번 실행돼야 합니다. 문서나 검색 결과가 바뀌면 이전 확인은 무효입니다.

**화면 검토**에서는 `theme="high-contrast"`에서 두 대화상자를 열고 다음 항목을 확인합니다.

- 색을 구분하지 않아도 제목, 대상 수, 실행 버튼의 글자로 쪽 삭제와 일괄 삭제를 구별할 수 있습니다.
- Escape 안내와 취소 버튼이 함께 보입니다. 취소 버튼에서 시작한 초점 테두리가 Tab 이동 중 잘리거나 이웃 버튼에 겹치지 않습니다.
- 취소하면 원래 누른 버튼으로 초점이 돌아옵니다. 좁은 화면에서도 한국어와 영어의 작업명과 영향 범위를 읽을 수 있습니다.

---

## 8. 보안 · 공급망 · 검증 스크립트 운영 (#816, #819, #836, #856–#858, #953, #977–#978, #992–#993, #1002)

- **CI 액션 고정 & 의존성 감사 (`#953`, `#1002`, `#816`)**: `.github/workflows/ci.yml`과 `.github/workflows/security-audit.yml`의 외부 액션은 커밋 해시로 고정하고 `persist-credentials: false`를 유지합니다. Dependabot(`.github/dependabot.yml`)이 npm·Cargo·Actions를 주간 점검하며, `security-audit.yml`이 `pnpm audit`·`cargo audit`·`tests/e2e/security-regressions.spec.ts`를 자동 실행합니다.
- **감사 예외 수명 주기 관리 (`#1105`)**: 활성 예외(`.cargo/audit.toml`의 `[advisories].ignore`, npm `auditConfig.ignoreCves`/`ignoreGhsas`)는 `scripts/audit-exceptions.json`에 `ecosystem`, `id`, `ownerRole`, `approvalRef`, `reviewExpiresAt`(`YYYY-MM-DD`)를 기록합니다. `node scripts/check-audit-exceptions.mjs`가 활성 목록과 메타데이터를 교차 검증하며, 메타데이터 누락·고아 항목·기한 누락·당일 도래(`due_today`)·만료(`expired`)가 있으면 **재검토 필요**로 표시하고 종료 코드 `1`로 실패시킵니다(기한 자동 연장 금지).
  - **예외 해제**: 의존성 패치로 권고가 해소되면 활성 ignore 목록과 `scripts/audit-exceptions.json`에서 함께 삭제하고 PR에서 `node scripts/check-audit-exceptions.mjs` 통과를 확인합니다.
  - **재승인 절차**: 기한이 도래하거나 만료된 예외는 담당 역할이 최신 영향 범위를 비공개로 재검토한 뒤, 새 승인 참조(PR/이슈)와 제한된 새 `reviewExpiresAt`을 PR로 갱신합니다. 공개 로그·`audit-exceptions.json`·CI 요약에는 내부 판단 메모나 세부 분석 원문을 남기지 않습니다.
- **보안 감사 요약 상태 구분 (`#1106`)**: `node scripts/security-audit-summary.mjs`는 `js-audit`과 `rust-audit`(및 실행 시 `audit-exceptions`)를 각각 `passed`(완료), `policy_failed`(정책 기준 미충족), `error`(실행 오류), `not_run`(미실행)으로 구분합니다. 한 검사에 오류가 나도 나머지 검사의 실행 여부가 요약에 남으며, 필수 검사 결과가 없거나 하나라도 `passed`가 아니면 전체 결과는 `FAILED`로 판정합니다. 공개 요약은 검사 이름·상태·다음 조치만 출력하고 원문 보고서는 임시 파일로만 처리한 뒤 삭제합니다.
- **신규 의존성 도입 유예 & 긴급 보안 패치 예외 (`#1274`)**: `pnpm-workspace.yaml`의 `minimumReleaseAge: 10080`(7일, `minimumReleaseAgeStrict: true`)과 `.github/dependabot.yml`의 `cooldown.default-days: 7`(github-actions·npm·cargo)로 동일 기준의 7일 유예를 적용합니다.
  - **긴급 보안 패치 예외 절차**: Dependabot **보안 업데이트**는 기본적으로 유예 기간을 우회합니다. pnpm에서 즉시 검증된 보안 패치 버전을 반영해야 할 때는 전역 설정을 끄지 말고, `pnpm-workspace.yaml`의 `minimumReleaseAgeExclude`에 권고 대상 패키지의 **정확한 버전**(`pkg@x.y.z`)만 PR로 추가합니다(와일드카드 금지). 권고 참조·승인자·7일 경과 후 제거 이슈를 PR에 기록하고, 유예 기간이 지나면 항목을 삭제합니다. 로컬 긴급 검증에 한해 `pnpm --config.minimumReleaseAge=0`을 1회성으로 사용할 수 있으나 잠금 파일 변경 PR에는 근거를 남깁니다.
- **로컬 보안 E2E 실행 (`#816`, `#1209`)**:
  - Chromium: `pnpm exec playwright test tests/e2e/security-regressions.spec.ts --project=chromium --trace=off`
  - WebKit: `pnpm exec playwright test tests/e2e/security-regressions.spec.ts --project=webkit --trace=off`
  - Firefox: `pnpm exec playwright test tests/e2e/security-regressions.spec.ts --project=firefox --trace=off`
- **PR 소스 경로 커버리지·문서 PR 건너뜀 점검 (`#1270`)**: `node scripts/check-pr-path-coverage.mjs` (`packages/*`, `crates/*` 누락/드리프트 및 문서 전용 PR 제외 여부 확인). 상세 규칙은 [CI_SECURITY.md](./CI_SECURITY.md) 참고.
- **Rust 릴리스 테스트 범위 vs 브라우저 WASM 검증 범위 (`#1297`)**:
  - 정기·수동 실행(`security-audit.yml`)에서 `#952` 릴리스 설정(`overflow-checks = true`, `panic = "abort"`)을 유지한 채 `cargo test --workspace --release --locked --no-fail-fast`를 실행하고 `node scripts/rust-release-summary.mjs`로 `dev`와 `release` 결과를 구분해 테스트 수와 상태만 공개합니다.
  - **네이티브 Rust 테스트 범위**: `vellum-core`의 도메인 IR·XFDF/XML/Office/PDF 파싱·서명/암호 검증·주석/이력 한도 로직과 `vellum-wasm`의 Rust FFI 경계 동작을 최적화 빌드에서 검증합니다.
  - **브라우저 WASM 별도 검증 범위**: `wasm32-unknown-emscripten` 컴파일 결과, PDFium + `vellum_core` 듀얼 WASM Worker 격리, COOP/COEP·`SharedArrayBuffer`, 브라우저 네트워크 차단(XFDF 외부/동일 출처 이미지 URL), 순환 아웃라인 중단, 실제 Chromium·WebKit·Firefox 렌더링 동작은 Playwright 보안 회귀 테스트에서 별도로 검증합니다.
- **경계 검사 로그 (`#836`)**: `pnpm verify:boundaries`는 규칙 이름, 저장소 상대 경로, 줄 번호만 출력하며 원본 소스 줄을 로그에 남기지 않습니다.
- **PR 캡처 개인정보 점검 (`#819`)**: 합성 문서만 사용하고 업로드 전 전체 화면·영상 전 구간에 PII/토큰/내부 경로가 없는지 확인하세요. 불확실하면 업로드하지 않고 합성 데이터로 재촬영합니다.
- **패키지 배포 파일 검증 (`#856`)**: `node scripts/verify-package-files.mjs`
- **자체 호스팅 WASM 자산 매니페스트 (`#857`)**: `node scripts/generate-asset-manifest.mjs --out asset-manifest.json` (로컬 절대 경로 미포함, 동일 입력에 결정적 출력).
- **E2E Fixture 출처 목록 (`#858`)**: 새 샘플을 `tests/fixtures/`에 추가할 때 `tests/fixtures/MANIFEST.json`에 등록 후 `node scripts/verify-fixtures-manifest.mjs`로 검증하세요.
- **WASM 컨테이너 도구 고정 (`#977`)**: `docker/Dockerfile.wasm`의 `EMSDK_TAG`·`RUST_VERSION`을 PR 리뷰로 갱신하고 2회 클린 빌드 결과를 비교해 롤백 가능성을 유지합니다.
- **SBOM 생성 (`#978`)**: `node scripts/generate-sbom.mjs --out sbom.json`
- **공유용 벤치마크 요약 (`#992`)**: `node scripts/format-bench-share.mjs report.json` (시나리오·메트릭·단위·수치·상태만 포함).
- **로컬 E2E 산출물 정리 (`#993`)**: 기본은 dry-run(`node scripts/cleanup-e2e-artifacts.mjs`), 삭제 시에만 `--confirm`을 명시합니다.
- **Strict CSP / Trusted Types (`#1001`)**: [CSP.md](./CSP.md) 참고.

### 실문서 회귀 보고서 검사 (#4318)

실문서 테스트마다 `real-document` 주석을 하나 붙이고 `description`에는 승인된 목록의 문서 ID를 넣습니다. 대표 호스트 프로젝트는 브라우저 이름 또는 `wc-`를 붙인 이름을 사용합니다. 두 이름은 같은 브라우저로 집계합니다. 실행 결과의 JSON 경로와 비교할 ID를 별도로 지정하면 보고서에 남은 사례만으로 전체 통과를 판단하는 일을 피할 수 있습니다.

```sh
node scripts/check-real-document-report.mjs /tmp/document-report.json \
  --document=doc-a --document=doc-b
```

위 ID는 사용 예시입니다. 기본 검사는 세 브라우저를 요구하며, 브라우저별로 보고서를 만들 때는 `--browser=webkit`처럼 범위를 지정합니다. 실패 출력에는 문서 ID, 브라우저 및 실패 유형만 포함됩니다. 실행 명령의 종료 상태도 별도로 확인하고, 주석이 없는 지문 대조군은 Playwright 실행 결과로 검증합니다. 실문서 보고서와 오류 첨부물은 공유 폴더 밖에 보관합니다. 기존 여정 검사는 `pnpm test:matrix`로 실행합니다.

기대값을 변경할 때는 사람이 확인한 페이지 수나 표시값, 파일 SHA-256, 제작 앱과 버전, 검토 근거를 함께 갱신합니다. 파일을 교체하는 경우 재배포와 개인정보를 다시 검토하고 기존 픽스처 등록 절차를 따릅니다.

### 대표 호스트 실문서 검사 실행 (#4318)

#4316 및 #4317의 승인된 사례가 등록되면, `tests/hosts/real-documents/pdf-cases.ts`의 `pdfRegressionCases`와 `office-cases.ts`의 `officeRegressionCases`에서 실행할 ID를 읽습니다. 두 목록을 모두 읽을 수 있어야 검사를 시작합니다. 대표 호스트인 웹 컴포넌트의 빌드를 미리보기로 실행하며, 브라우저를 지정하지 않으면 Chromium·Firefox·WebKit에서 같은 목록을 검사합니다.

```sh
node scripts/run-real-document-tests.mjs
node scripts/run-real-document-tests.mjs --browser=webkit
```

실행기는 Playwright JSON과 실패 시 자동으로 생성되는 페이지 스냅숏을 별도의 임시 디렉터리에 넣습니다. 결과 검사가 끝나면 그 디렉터리를 지우고 문서 ID, 브라우저, 실패 유형만 출력합니다. 기존 화면 검사와 호스트 여정에서는 실문서 전용 명세를 제외합니다.

실문서를 등록한 뒤에는 릴리스의 브라우저별 여정 검사 다음 단계로 아래 명령을 연결할 수 있습니다. 기존 여정과 결과 업로드 설정은 그대로 사용할 수 있습니다.

```yaml
- name: Require representative-host real document cases
  run: node scripts/run-real-document-tests.mjs --browser="${{ matrix.browser }}"
```

### 압축 객체를 쓴 PDF의 변환 결과 확인 (#1149, #1163)

`tests/fixtures/rewrite-streams.pdf`는 문서 카탈로그와 쪽 사전이 객체 스트림에 들어 있는 두 쪽짜리 합성 문서입니다. 저장소 루트에서 SDK를 빌드한 뒤 두 검사를 실행합니다. 독립 해석기 검사에는 Node.js 24와 Python 패키지를 실행할 수 있는 `uv`가 필요합니다.

```sh
pnpm build
uv run --with pikepdf==10.19.0 node scripts/check-pdf-rewrites.mjs
pnpm exec playwright test tests/e2e/pdf-rewrite-streams.spec.ts tests/e2e/pdf-conversion-metadata.spec.ts
```

첫 검사는 원본과 SDK의 9개 저장본을 [pikepdf](https://pikepdf.readthedocs.io/en/latest/api/main.html#pikepdf.Pdf.open)에서 `attempt_recovery=False`로 읽습니다. 각 문서의 쪽 수, 제목 순서, 크기, 글꼴 참조, 구문, 제목, 작성자, 문서 정보 참조와 식별자 두 개를 검사하며 한 건이라도 실패하면 종료 코드가 0이 아닙니다. 브라우저 검사는 PDFium Worker에서 같은 자료를 다시 열어 텍스트와 표시 결과를 비교합니다. 흑백 변환은 색 변경을 확인하고, 글꼴 포함은 합성 글꼴에 없는 문자의 윤곽 비교를 제외합니다. 이 검사는 PDF/A 또는 PDF/UA 인증을 제공하지 않습니다.

문서 정보 검사는 합성 문서의 제목과 작성자, 식별자를 출력합니다. 실제 업무 문서를 사용하지 마세요. 첨부 파일이 있는 PDF/A-3b 결과는 첨부 바이트까지 대조합니다. 브라우저에서는 저장본을 PDFium으로 열고 마지막 트레일러를 검사합니다. 두 식별자가 다른 합성 사본도 사용해 두 번째 값을 첫 번째 값으로 잘못 복제하는 경우를 구분합니다.

### PDF 편집 후 문서 정보 확인 (#1443)

저장소 루트에서 `pnpm exec vitest run packages/core/tests/pdf-edit-metadata.test.ts`와 빌드 후 `pnpm exec playwright test tests/e2e/pdf-edit-metadata.spec.ts`를 실행합니다. PDFium은 이전 저장본의 제목을 읽을 수도 있으므로 마지막 트레일러의 `/Info` 번호와 세대를 별도로 검사합니다. 양식·서명·OCR·XFA 변환과 쪽 레이블 저장은 편집 결과까지 다시 읽습니다. 서명 필드는 모의 콜백으로 저장하며 인증서의 유효성을 검사하지 않습니다.

### 무손실 PDF 최적화의 화면 회귀 검사 (#1147)

빌드 후 저장소 루트에서 다음 두 검사를 실행합니다.

```sh
pnpm exec vitest run packages/core/tests/pdf-lossless-comparison.test.ts
pnpm exec playwright test tests/e2e/pdf-lossless.spec.ts
```

브라우저별로 전용 Worker에서 합성 벡터 PDF를 만들고 미사용 객체와 중복 스트림을 제거합니다. 동기·비동기 최적화 결과가 각각 원본보다 작아졌는지 확인합니다. 손실 압축과 색 변환은 대상에서 제외합니다.

각 비교에서 원본과 사본을 따로 다시 엽니다. 쪽 수와 각 위치의 너비·높이·회전을 확인하고 PDFium으로 72 dpi(1 pt당 1 px), 흰 배경, 추가 회전 0°로 렌더링합니다. PDF에 지정된 90°와 270° 회전은 PDFium이 적용합니다. 같은 브라우저 안에서 동일한 PDFium 빌드로 글꼴에 의존하지 않는 도형을 정수 크기로 그리므로 허용 오차는 0입니다. `diffRgbaBuffers`의 `threshold`를 0으로 두고 RGBA 채널 하나만 1만큼 달라도 해당 픽셀을 차이로 셉니다.

크기와 회전이 같은 첫 두 쪽을 교환하면 해당 쪽만 달라져야 합니다. 크기·회전 차이, 쪽 누락, 모의 렌더링 실패, 잘린 픽셀 버퍼는 일치로 처리하지 않습니다. 비교 로그에는 쪽 번호와 변경 픽셀 수, 전체 픽셀 수, 판정만 남깁니다. 원본과 사본의 이미지 및 차이 이미지는 Worker 밖으로 전송하거나 게시하지 않습니다.

### 주석 이력 재생 검사 (#1299)

[합성 시나리오](../tests/fixtures/annotation-history.json)는 612 × 792 pt 문서 세 쪽에서 같은 편집을 17단계로 재생합니다. 원본 메모와 답글 추가, 수정, XFDF 병합, 쪽 이동과 시계 방향 90도 회전, 이력 전체 왕복, 답글을 포함한 삭제와 복원을 다룹니다. 쪽 이동과 회전은 저장된 이력의 위치도 변경하며 주석 실행 취소 항목을 추가하지 않습니다.

`records`의 이름은 예상 상태를 가리킵니다. `expected`는 해당 단계 직후의 목록 순서입니다. ID와 XFDF의 `name`은 고정하고, 답글의 상위 ID와 쪽 번호(0부터 시작), 종류, 내용, 실행 취소·다시 실행 가능 여부는 정확하게 비교합니다. 자동 생성 시각과 런타임 핸들은 비교에서 제외합니다. 사각형은 표시 방향의 왼쪽 위를 기준으로 쪽 크기에 대해 정규화한 x, y, 너비, 높이입니다. 각 성분의 절대 오차는 Rust f32와 XFDF 좌표 변환을 고려해 0.00001까지 허용합니다. 예상 사각형은 두 구현의 실행 결과를 복사하지 않고 시나리오에 직접 지정합니다.

로컬 WASM과 SDK를 같은 소스에서 빌드한 뒤 실행합니다. Playwright는 실제 `pdf-worker.js` 생성을 관찰하고, 로컬 `vellum_core.wasm`의 SHA-256으로 검증한 모듈에서 Rust 버전을 읽습니다. 검증 실패 시 시나리오·단계(1부터 시작, 준비 중에는 0)·항목 이름만 남깁니다. 원문이 포함될 수 있는 디버그 출력과 트레이스를 공유하지 마세요.

```sh
cargo test -p vellum-core --test annotation_history_parity
pnpm exec playwright test tests/e2e/annotation-history-parity.spec.ts
```

## 래퍼 개발

공개 선언은 `packages/viewer-contract/src`에서 수정하고 `pnpm generate`로 반영합니다. 네 프레임워크의 src 전체와 UI의 generated 디렉터리 및 두 공개 진입점은 생성기가 관리합니다. 생명주기 변경은 `tools/wrapper-generator`의 해당 템플릿에 적용합니다. `pnpm verify`가 생성 결과와 공개 타입을 대조합니다.

`pnpm build:all` 후 `node tests/hosts/serve.mjs angular22 dev`로 개발 서버를 실행합니다. `preview`를 지정하면 배포 빌드를 서비스합니다. 대상 목록은 `tests/hosts/targets.mjs`에 있으며 주소와 포트는 예를 들어 `VELLUM_HOST_ANGULAR22_ADDRESS`와 `VELLUM_HOST_ANGULAR22_PORT`로 설정합니다. Viewer는 루트, Workspace는 `/workspace.html`에서 확인합니다.
