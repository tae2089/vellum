# Viewer와 Workspace 래퍼 이전 가이드

0.3.0부터 React와 Vue의 이벤트 콜백이 원본 CustomEvent를 받습니다. 0.2.0에서 이전할 때는 기존 앱이 사용하는 버전을 먼저 잠그고, [전체 API](./viewer-reference.md)와 아래 예제를 확인하세요.

## 패키지와 참조

| 환경                 | 설치할 패키지         | Viewer                  | Workspace                       | 참조                          |
| -------------------- | --------------------- | ----------------------- | ------------------------------- | ----------------------------- |
| Web Component        | `@vellum-sdk/ui`      | `@vellum-sdk/ui/viewer` | `@vellum-sdk/ui/workspace`      | DOM 요소                      |
| React 18·19          | `@vellum-sdk/react`   | `@vellum-sdk/react`     | `@vellum-sdk/react/workspace`   | `ref.current`                 |
| Vue 3.4 이상 3.x     | `@vellum-sdk/vue`     | `@vellum-sdk/vue`       | `@vellum-sdk/vue/workspace`     | 템플릿 ref의 `value`          |
| Angular 21·22        | `@vellum-sdk/angular` | `@vellum-sdk/angular`   | `@vellum-sdk/angular/workspace` | `@ViewChild(VellumViewer)` 등 |
| Svelte 5.40 이상 5.x | `@vellum-sdk/svelte`  | `@vellum-sdk/svelte`    | `@vellum-sdk/svelte/workspace`  | `bind:this`                   |

저장소에서 먼저 사용하려면 `pnpm install --frozen-lockfile`과 `pnpm build:all`을 실행합니다. 같은 pnpm 워크스페이스의 앱에서 예를 들어 `pnpm --filter my-app add @vellum-sdk/react@workspace:* @vellum-sdk/core@workspace:*`를 실행합니다. 배포 후에는 앱에 맞는 Vellum 래퍼를 고르고 래퍼와 같은 버전의 `@vellum-sdk/core`를 설치합니다. React는 react-dom도 같은 세대를 사용합니다.

브라우저에서 SDK를 불러오고 요소를 담는 컨테이너에 높이를 지정하세요. 빌드된 `@vellum-sdk/core/assets` 디렉터리의 내용을 `/vellum-assets`에서 서비스합니다. HTML과 Worker 응답에 `Cross-Origin-Opener-Policy: same-origin`과 `Cross-Origin-Embedder-Policy: require-corp`를 적용하세요. 캐시 재검증 응답에도 헤더를 유지합니다.

각 래퍼는 이름 있는 내보내기 `VellumViewer`, `VellumWorkspace`를 제공합니다. Angular는 standalone 컴포넌트를 imports에 등록하고 `ng-vellum-viewer` 또는 `ng-vellum-workspace`를 사용합니다. Viewer만 필요하면 기본 래퍼 진입점을 선택하세요. Workspace 진입점은 두 요소를 등록합니다.

## React와 Vue 이벤트 변경

기존 콜백 매개변수에 직접 들어오던 값은 이제 원본 CustomEvent의 detail에서 읽습니다.

| 콜백                     | 이전                              | 변경 후                                         |
| ------------------------ | --------------------------------- | ----------------------------------------------- |
| `onPageChange`           | `page => showPage(page)`          | `event => showPage(event.detail.page)`          |
| `onDocumentLoad`         | `doc => showTitle(doc.title)`     | `event => showTitle(event.detail.title)`        |
| `onMaskAuthorsChange`    | `flag => setMask(flag)`           | `event => setMask(event.detail.maskAuthors)`    |
| `onMaskFormValuesChange` | `flag => setMask(flag)`           | `event => setMask(event.detail.maskFormValues)` |
| `onError`                | `message => showError(message)`   | `event => showError(event.detail.message)`      |
| `onDiagnostic`           | `summary => report(summary.code)` | `event => report(event.detail.code)`            |

React에서는 다음처럼 이벤트를 받습니다.

```tsx
<VellumViewer
  onPageChange={(event) => showPage(event.detail.page)}
  onDocumentLoad={(event) => showTitle(event.detail.title)}
  onExternalLink={(event) => event.preventDefault()}
/>;
```

Vue SFC에서도 같은 이벤트가 전달됩니다.

```vue
<VellumViewer
  @page-change="showPage($event.detail.page)"
  @document-load="showTitle($event.detail.title)"
  @external-link="$event.preventDefault()"
/>
```

외부 링크는 콜백이 끝나기 전에 취소합니다. 오류 원문에는 문서 정보가 포함될 수 있으므로 요약만 필요하면 `onDiagnostic`만 사용하세요. `onPdfSave`는 다운로드 직전에 PDF 바이트가 준비됐다는 알림입니다. 디스크 저장 성공 여부는 호스트의 저장 결과로 확인하세요.

## 로드와 종료 순서

1. 옵션과 구독을 설정한 뒤 문서를 엽니다. 같은 렌더에서 옵션과 `src`를 변경할 수 있습니다. 허용 목록을 생략하면 기본 정책을 사용하고 빈 배열은 명시적으로 전달됩니다.
2. URL 문자열과 File을 `src`에 전달할 수 있습니다. 같은 파일을 다시 열거나 추가 옵션이 필요하면 마운트된 참조에서 `await viewer.loadDocument(file, options)`를 호출하세요. 한 요청에 두 경로를 동시에 사용하면 중복 로드될 수 있습니다.
3. 참조에서 `viewer.getEngine()`, `viewer.getLastLoadedSource()` 또는 `workspace.getViewerElement("secondary")`를 호출할 수 있습니다. 분할 종료 후 다시 열면 새 보조 요소를 얻어야 합니다. Workspace 자체 오류와 각 패널의 문서 이벤트를 구분하세요.
4. 컴포넌트를 제거하면 래퍼 구독을 즉시 해제합니다. 필요한 저장 작업은 제거 전에 완료하세요. 호스트가 직접 등록한 DOM 리스너는 호스트가 해제합니다.

[React·Vue 참조 테스트](../tests/e2e/wrapper-parity.spec.ts)와 [8개 환경의 데모](../tests/hosts/)에서 실제 사용 예를 확인할 수 있습니다.
