# 릴리스 의존성 명세서(SBOM) · 비교 · 버전 교차 검증 가이드

이 문서는 게시 권한이나 외부 업로드 없이 로컬에서 수행하는 릴리스 검증 절차(`#1271`, `#1107`, `#1210`)를 설명합니다.

## 1. 배포 SBOM 생성 및 실행 의존성 검증 (`#1271`)

배포되는 6개 SDK 패키지(`@vellum-sdk/core`, `@vellum-sdk/ui`, `@vellum-sdk/react`, `@vellum-sdk/vue`, `@vellum-sdk/angular`, `@vellum-sdk/svelte`)의 직접/하위 실행 의존성, 개발 의존성 구분, 잠금 파일(`pnpm-lock.yaml`, `Cargo.lock`)의 확정 버전, 그리고 `native/build-wasm.sh`에 고정된 PDFium 실행 파일의 버전·출처를 포함해 SBOM을 생성하고 검증합니다.

```sh
# SBOM 생성 + 필수 실행 의존성/PDFium 누락 검사
node scripts/generate-sbom.mjs --verify --out sbom.json

# 이미 생성된 SBOM 파일 재검증 (누락/범위 표기/PDFium 미기재 시 종료 코드 1)
node scripts/generate-sbom.mjs --check sbom.json
```

주요 확인 항목:

- `publishedPackages`: 각 SDK 패키지의 `runtimeDependencies`(직접 + 하위), `devDependencies`, `peerDependencies` 구분 기록.
- `components`: `(ecosystem, name, version)` 단위로 정렬·병합하되, **동일 패키지의 서로 다른 버전은 임의로 합치지 않습니다.**
- `scope`: `runtime` / `optional` / `peer` / `dev` 구분 (`runtime` 항목은 `^`, `~`, `workspace:*` 같은 범위 표기를 허용하지 않음).
- `pdfium`: `ecosystem: "native"`, `name: "pdfium"`, `version`, `tag`, `source`, `sha256` 포함.

## 2. 두 릴리스 SBOM 로컬 비교 (`#1107`)

기준 릴리스 SBOM과 배포 후보 SBOM을 **외부 전송 없이 로컬에서** 비교하여 생태계별 추가(`+`)·제거(`-`)·버전 변경(`~`)을 확인합니다.

```sh
# 사람이 읽기 쉬운 요약 및 상세 차이 확인
node scripts/diff-sbom.mjs --baseline sbom-prev.json --candidate sbom-next.json

# 기계 판독용 JSON 출력
node scripts/diff-sbom.mjs --baseline sbom-prev.json --candidate sbom-next.json --json
```

동작 규칙:

- 항목 순서만 변경된 경우 변경 없음(`unchanged`, 변경 수 `0`)으로 처리합니다.
- 동일 패키지가 여러 버전을 갖는 경우 공통 버전을 제외한 뒤, 양쪽에 남은 버전이 각각 1개씩일 때만 버전 변경으로 표시하고 그 외에는 추가·제거로 그대로 유지합니다.
- 파일 누락, JSON 구문 오류, 필수 필드(`bomFormat`, `specVersion`, `releaseVersion`, `components[].ecosystem/name/version`) 누락 시 **"변경 없음"이 아니라 "비교 불가 (comparison unavailable)"** 로 안내하고 **종료 코드 `1`** 로 실패합니다.
- 출력에는 `baseline` / `candidate` 라벨만 사용하며 로컬 절대 경로를 노출하지 않습니다.

## 3. 배포 후보 버전 교차 검증 (`#1210`)

게시 전에 배포 예정 버전(`--expected`)을 기준으로 6개 SDK 패키지 버전, WASM 실행 자산 목록(`scripts/generate-asset-manifest.mjs`), SBOM의 릴리스 버전(`scripts/generate-sbom.mjs`)이 모두 같은지 대조합니다. 게시 권한이 필요하지 않습니다.

```sh
# 1) 자산 매니페스트 및 SBOM 생성
node scripts/generate-asset-manifest.mjs --out asset-manifest.json
node scripts/generate-sbom.mjs --verify --out sbom.json

# 2) 버전 교차 검증 (일치/불일치/확인 불가 판정)
node scripts/verify-release-versions.mjs \
  --expected 0.3.0 \
  --manifest asset-manifest.json \
  --sbom sbom.json

# JSON 형식 출력
node scripts/verify-release-versions.mjs \
  --expected 0.3.0 \
  --manifest asset-manifest.json \
  --sbom sbom.json \
  --json
```

동작 규칙:

- 대상 자료는 `sdk-core`, `sdk-ui`, `sdk-react`, `sdk-vue`, `sdk-angular`, `sdk-svelte`, `asset-manifest`, `sbom`입니다.
- 각 자료와 전체 결과를 `match`(일치) / `mismatch`(불일치) / `unavailable`(확인 불가)로 구분합니다.
- 필수 자료가 없거나 버전/형식 필드가 비어 있으면 통과시키지 않고 **종료 코드 `1`** 로 종료합니다.
- 요약 출력에는 **자료 종류와 판정만** 표시하여 민감 경로·환경 변수·원본 데이터 노출을 방지합니다(`#819`).

## 프레임워크 래퍼 출시 후보

[전환 검토 기록](wrapper-release-review.md)과 [호환성 변경 목록](wrapper-migration.md)을 함께 확인합니다. 배포할 커밋에서 다음 명령을 실행합니다.

```sh
pnpm install --frozen-lockfile
pnpm verify:generated
pnpm generate
git diff --exit-code
pnpm verify
bash native/build-wasm.sh
pnpm sync:rhwp
node scripts/check-worker-wasm-abi.mjs --require-artifacts
pnpm verify:consumers
pnpm exec playwright install --with-deps chromium firefox webkit
pnpm test:release
```

CI는 PR에서 Chromium 16개 조합을 검사합니다. 매일 UTC 16시 30분, main 푸시, v 태그 푸시 및 수동 실행에서는 배포 빌드로 세 브라우저의 48개 조합을 검사합니다. GitHub Actions에서 실행한 커밋과 `browser-results-<sha>` 아티팩트의 커밋이 출시 후보와 일치해야 합니다. 실패 시 결과 JSON에서 프로젝트 이름과 테스트 파일을 확인하고 `pnpm exec playwright show-trace <trace.zip>`으로 조사합니다. 기록은 14일 동안 보관합니다.

실패, 건너뛰기, 누락, 중복 또는 재시도가 하나라도 있으면 출시 검토를 보류합니다. 태그 생성이나 패키지 게시는 자동으로 수행하지 않습니다.
