# AGENTS.md — Vellum

AI 에이전트가 이 저장소에서 작업할 때 반드시 지켜야 할 핵심 규칙입니다. 상세 내용은 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)와 [docs/DEVELOPMENT.md](./docs/DEVELOPMENT.md)를 참고하세요.

## 1. 프로젝트 맥락 & 아키텍처

- **목표**: 멀티 프레임워크 오픈소스(MIT) 웹 문서 뷰어 SDK **Vellum** (깔끔한 패키지 경계와 실용적인 검증 유지).
- **기술 스택**: Rust(`crates/vellum-core`, `crates/vellum-wasm`) + 프리빌드 PDFium WASM 듀얼 모듈(Dedicated Web Worker) + Headless TS SDK(`packages/core`) + Lit Shadow DOM Web Component(`packages/ui`) + 얇은 프레임워크 래퍼(`packages/react`, `packages/vue`).

## 2. 계층별 경계 규칙

- `crates/*` (Rust): 도메인 IR, XFDF/JSON 직렬화, Command/Undo 스택, 검색/인덱싱. DOM/UI 의존 금지.
- `native/pdfium_bridge.cpp`: PDFium과 Rust staticlib을 잇는 얇은 FFI 래퍼. 비즈니스 로직 누적 금지.
- `packages/core`: 헤드리스 SDK, `DocumentAdapter`, **전용 Web Worker 브릿지**, 뷰포트/상태 관리. UI 프레임워크 의존 금지.
- `packages/ui`, `packages/react`, `packages/vue`: Shadow DOM UI 및 얇은 래퍼 전용. 엔진 핵심 로직 직접 구현 금지.
- **네이밍 & 모듈 분리**: `TS/JS` 파일은 `kebab-case`(함수 `camelCase`, 타입/컴포넌트 `PascalCase`), `Rust/C++` 파일·함수는 `snake_case`로 유지합니다. UI는 `components/`·`styles/`·`controllers/`로 분리하고 모든 소스 파일은 `400줄` 이하를 유지합니다(`pnpm verify`에서 자동 차단).
- **범용·표준 기반 구현 원칙 (테스트 맞춤·경험적 해킹 금지)**:
  - 특정 테스트 입력·파일명·단일 로케일·고정 픽셀값에 맞춘 하드코딩이나 임시 분기(heuristic)를 추가하지 마세요.
  - PDF·OOXML·CFBF·ZIP·MIME·XML 등 구조화된 포맷은 Ad-hoc 정규식 대신 기존 공용 구조적 파서(`scanPdfDictEntries`, `resolveLatestPdfTrailer`, `parseAllPdfObjects`, `xml_tag_scan`, `stream_filters` 등)를 재사용하고, 표준 명세(ISO/ECMA/RFC) 기준으로 처리하세요.
  - 언어·Charset·레이아웃 수치·썸네일 높이·타이밍은 고정 상수 대신 문서 메타데이터·`getComputedStyle`·종횡비·표준 이벤트(`scrollend` 등)에서 동적으로 계산하세요.
  - 미지원 기능·파싱 실패는 조용히 추측하지 말고 명시적 에러(`VellumError`) 또는 경고로 처리하세요.

## 3. 스레딩 & 실행 모델 (필수)

- **전용 Web Worker 내 듀얼 WASM (`pdfium.wasm` + `vellum_core.wasm`) + Transferable / `SharedArrayBuffer`** 모델을 사용합니다.
- **메인 스레드에서 동기 PDFium/WASM 렌더링을 호출하지 마세요.** 모든 무거운 WASM 작업은 전용 Web Worker를 거쳐 비동기로 실행해야 합니다.
- 호스트 앱은 `Cross-Origin-Opener-Policy: same-origin` 및 `Cross-Origin-Embedder-Policy: require-corp` 헤더를 제공해야 합니다.

## 4. 진행 방식: GitHub Issue 기반 Intent → Spec → Slice

- **`[Intent]` Issue**: `/grill-me`로 도출된 배경·의도(Why), Decision Log, 버린 대안, 제약 조건을 `.github/ISSUE_TEMPLATE/intent.yml`로 GitHub Issue에 기록합니다.
- **Spec-First (`[Spec]` Parent Issue)**: 새 Phase나 주요 기능 구현 전 `.github/ISSUE_TEMPLATE/spec.yml` 기준으로 상위 Intent를 연결하고 문제 정의·범위/비범위·아키텍처 경계·리스크·전체 완료 기준을 GitHub Issue에서 합의합니다.
- **수직 슬라이스 분해 (`[Slice]` Sub-Issue)**: Spec을 단일 PR / 단일 세션 크기의 Vertical Slice 이슈(`.github/ISSUE_TEMPLATE/vertical-slice.yml`)로 분해합니다. 각 이슈는 `Parent Spec`, `AFK`/`HITL`, `Blocked by #N`, 할 일, 완료 조건(DoD)을 포함합니다.
- **수직 슬라이스 순서**: `Phase 1 → 2 → 3 → 4 → 5` 순으로 진행합니다. 이전 Phase의 DoD(완료 기준)를 통과하기 전에는 다음 Phase를 시작하지 않습니다.
- **Phase 1 주의 (결정 완료 — #3)**: 프리빌드 `pdfium-wasm.tgz`(PDFium 162)에는 `libpdfium.a`가 없고 `pdfium.js` + `pdfium.wasm`이 제공되므로, 전용 Web Worker 내 듀얼 WASM(`pdfium.wasm` + `vellum_core.wasm`) 구성을 사용합니다. `native/pdfium_bridge.cpp`는 추후 커스텀 단일 WASM 빌드 참고용으로 보존합니다.
- **Git 워크플로우**: 한 번에 1개 `[Slice]` 이슈만 잡아 기능 브랜치(예: `feat/issue-12-wasm-worker`)에서 구현하고, Conventional Commits(`<type>(<scope>): <subject>`) 및 `pnpm verify` 통과·리뷰 후 `Closes #<num>` PR로 마무리합니다. UI·렌더링 PR은 orphan 브랜치 `pr-assets`에 캡처/영상을 올려 PR 본문에 인라인 첨부합니다.
- **에러 & i18n**: SDK 에러는 `VellumError`(`VellumErrorCode`)로 던지고, 기본 UI/에러 문구는 `packages/core/src/i18n.ts`의 `ko`/`en` 번들에 함께 추가합니다.
- **WASM · 브라우저 · 메모리**: `.wasm` 빌드 산출물은 Git에 커밋하지 마세요(`.gitignore`). 지원 브라우저는 **Chrome, Safari, Firefox**(`chromium`/`webkit`/`firefox`)이며, 대용량 문서(100페이지+)는 뷰포트 밖 캔버스 LRU 캐시 상한(최대 12~16페이지)을 유지합니다.

## 5. 필수 검증 명령어 (DoD)

변경 완료 또는 PR 전에는 **단일 통합 기계식 검증 명령어 `pnpm verify`**를 반드시 통과시키세요. (GitHub Actions CI `.github/workflows/ci.yml`에서도 동일하게 강제됩니다.)

- `pnpm verify` — `verify:boundaries` + `lint:ts`(Biome) + `lint:rust`(rustfmt/clippy `-D warnings`) + `typecheck` + `test:rust` + `build:all`
- `pnpm format:ts` — Biome 포맷/안전한 수정 자동 적용
- Vitest (`@vellum-sdk/core` 단위 테스트) — 셋업 완료 후 필수 실행
- Playwright E2E (한글 PDF 렌더링·검색·주석 등 주요 시나리오) — 셋업 완료 후 필수 실행

## 6. 작업별로 읽을 문서

- 변경을 실제 화면에서 확인할 때: [.pi/skills/verify/SKILL.md](./.pi/skills/verify/SKILL.md)
- 어떤 기능과 테스트가 있는지 찾을 때: [.omh/feature-map.md](./.omh/feature-map.md)
- 판단하기 전에: [.omh/ai-mistakes.md](./.omh/ai-mistakes.md). 사람이 에이전트의 판단을 바로잡으면 이 목록에 한 항목을 추가합니다.
- 전체 검사는 `bash .omh/check.sh`, 바뀐 파일만 빠르게 볼 때는 `bash .omh/auto-check.sh`입니다. 기계적으로 잡을 수 있는 규칙은 `scripts/custom-lint.mjs`에 추가합니다.
