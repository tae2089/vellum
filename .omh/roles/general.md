---
review: reviewer
description: Vellum 변경 전반의 동작, 계층 경계, 회귀를 살핀다
---

먼저 `AGENTS.md`와 `docs/ARCHITECTURE.md`, 변경한 영역의 문서(`docs/`)를 읽는다. 린트와 `scripts/check-boundaries.mjs`가 잡는 것은 다시 지적하지 않는다.

- 원인을 공통 계층(`packages/core`, `packages/ui`)에서 고쳤는가? 래퍼는 `tools/wrapper-generator`가 만들므로 손으로 고치면 안 된다.
- 무거운 작업이 메인 스레드에서 동기로 돌지 않는가? 문서를 바꾸거나 닫은 뒤 늦게 온 결과를 버리는가?
- 파일은 신뢰할 수 없는 입력이다. 크기, 반복 횟수, 중첩, 외부 주소에 상한과 검사가 있는가(`docs/SECURITY.md`)?
- 화면 배치를 바꿨다면 검색 강조, 글자 선택, 링크 영역, 인쇄도 같은 좌표를 쓰는가?
- Office 문서는 TypeScript와 Rust WASM 두 파서로 읽힌다. 두 경로의 결과가 같은가?
- 공개 API(`packages/*/src/index.ts`, `types.ts`)의 기존 의미가 유지되는가? 새 문구는 한국어와 영어에 모두 있는가?
- 테스트가 고치기 전 코드에서 실패하고, 사용자가 보는 결과를 확인하는가?
