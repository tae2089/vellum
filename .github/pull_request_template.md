## 연결된 이슈

- Closes #
- Parent Spec: #

## 변경 요약

-

## 화면 캡처 / 시연 (UI · 렌더링 변경 시 필수)

### 공개 전 개인정보 확인 체크리스트 (#819)

- [ ] 합성 문서 또는 공개 가능한 샘플만 사용했습니다(실제 사용자 문서·계정·토큰 미포함).
- [ ] 캡처 화면 전체와 영상 전 구간에 개인 식별 정보(PII)·이메일·내부 경로가 없음을 확인했습니다. (해당 없으면 아래에 "해당 없음" 표기)

> `main` 브랜치 용량을 지키기 위해 이미지/영상은 orphan 브랜치 `pr-assets`의 `pr-<번호>/` 경로에 업로드한 뒤 인라인 링크로 첨부합니다.

- `![변경 화면 설명](https://raw.githubusercontent.com/tae2089/vellum/pr-assets/pr-<num>/<file>.png)`

## 검증 결과 (DoD)

- [ ] `pnpm verify` 통과 (`verify:boundaries`, Biome, rustfmt/clippy, `test:rust`, `test:ts`, `build:all`, `typecheck`)
- [ ] 해당 계층 테스트 추가 및 통과 (Rust / Vitest / Playwright E2E)
- [ ] 계층 경계 및 Worker+SAB 스레딩 원칙 준수 확인
