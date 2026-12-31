# Vellum 공개 API 전환 기준

기준 커밋 1b51c81 · S1.1 · #2273. 이전 선언은 #2273 브랜치에서 UI 빌드 후 node tools/wrapper-generator/inventory.mjs 로 대조한다. 현재 선언은 pnpm verify:api 로 검사한다. 이 목록은 이전 버전의 동작을 비교하기 위한 기록이다.

## 공개 경로

- @vellum-sdk/ui → ./dist/index.js / ./dist/index.d.ts
- @vellum-sdk/ui/viewer → ./dist/viewer.js / ./dist/viewer.d.ts
- @vellum-sdk/ui/workspace → ./dist/workspace.js / ./dist/workspace.d.ts
- @vellum-sdk/react → ./dist/index.js / ./dist/index.d.ts
- @vellum-sdk/react/workspace → ./dist/workspace.js / ./dist/workspace.d.ts
- @vellum-sdk/vue → ./dist/index.js / ./dist/index.d.ts
- @vellum-sdk/vue/workspace → ./dist/workspace.js / ./dist/workspace.d.ts

## Shared

- property `trustedTypesPolicy?: TrustedTypesPolicyLike;`
- property `trustedRootFingerprints?: readonly string[];`
- property `allowedAssetOrigins?: readonly string[];`
- property `allowedAdapters?: readonly string[];`
- get `get allowedLinkDomains(): readonly string[] | undefined;`
- set `set allowedLinkDomains(value: readonly string[] | undefined);`
- get `get genericDownloadNames(): boolean;`
- set `set genericDownloadNames(value: boolean);`
- get `get genericPrintTitle(): boolean;`
- set `set genericPrintTitle(value: boolean);`
- property `disabledElements: string[];`
- property `hideAddressHeaders: boolean;`
- property `restrictToOwnAuthor: boolean;`
- property `memoryBudgetBytes?: number;`
- property `maxDocumentBytes?: number;`
- property `currentUser: string;`
- property `respectPermissions: boolean;`
- property `readOnly: boolean;`
- property `disableForms: boolean;`
- property `disableTextSelection: boolean;`
- property `keepSelectedTool: boolean;`
- property `disableContextMenu: boolean;`

## Viewer

Shared의 모든 속성과 접근자를 상속한다.

- property `theme: ViewerTheme;`
- property `locale: VellumLocale;`
- property `hideBars: boolean;`
- property `maskAuthors: boolean;`
- property `maskFormValues: boolean;`
- property `maxCachedPages: number;`
- property `assetsPath: string;`
- property `customFontUrl: string;`
- property `fontIntegrity?: Readonly<Record<string, string>>;`
- property `disableBrowserFontSubstitution: boolean;`
- property `fileAccept: string;`
- property `redactionFillColor: string;`
- property `redactionOutlineColor: string;`
- property `minRsaKeyBits?: number;`
- property `minEcKeyBits?: number;`
- property `requireRevocationCheck: boolean;`
- property `warnOnUnload: boolean;`
- property `autoRecover: boolean;`
- property `src: string;`
- method `verifySignatures(options?: Parameters<VellumEngine["verifySignatures"]>[0]): Promise<PdfSignatureReport>;`
- method `clearDocument(): void;`
- method `getLastLoadedSource(): DocumentSource | null;`
- method `getLastLoadedOptions(): LoadDocumentOptions | undefined;`
- function `registerHeaderItem: (item: CustomHeaderItem) => void;`
- function `unregisterHeaderItem: (id: string) => boolean;`
- function `registerCustomPanel: (panel: CustomPanelDefinition) => void;`
- function `unregisterCustomPanel: (id: string) => boolean;`
- function `toggleCustomPanel: (id: string) => boolean;`
- function `getEngine: () => VellumEngine;`
- function `syncAnnotations: () => Promise<void>;`
- function `exportXfdf: () => Promise<string>;`
- function `importXfdf: (xml: string) => Promise<number>;`
- function `saveDocument: (options?: SaveDocumentOptions) => Promise<Uint8Array<ArrayBufferLike>>;`
- function `extractPages: (pageIndices: number[]) => Promise<Uint8Array<ArrayBufferLike>>;`
- function `mergeDocument: (source: DocumentSource) => Promise<void>;`
- function `applyRedactions: () => Promise<RedactionResult>;`
- method `loadDocument(source: DocumentSource, options?: LoadDocumentOptions): Promise<void>;`
- method `goToPage(pageNumber: number): void;`
- method `runCommand(command: ViewerCommand): boolean;`
- method `getControlState(): ViewerControlState;`
- method `setZoomAnchored(nextZoom: number, anchor?: { x: number; y: number; }): void;`

## Workspace

Shared의 모든 속성과 접근자를 상속한다.

- property `theme: ViewerTheme;`
- property `locale: VellumLocale;`
- property `assetsPath: string;`
- property `maskTitles: boolean;`
- method `getDisplayTitle(tab: WorkspaceTab): string;`
- method `hasUnsavedChanges(): boolean;`
- method `resetWorkspace(options?: WorkspaceResetOptions): Promise<boolean>;`
- method `addTab(title?: string, src?: string): WorkspaceTab;`
- method `selectTab(id: string): boolean;`
- method `selectSecondaryTab(id: string): boolean;`
- method `closeTab(id: string): boolean;`
- get `get splitMode(): boolean;`
- set `set splitMode(enabled: boolean);`
- method `toggleSplitView(): boolean;`
- method `getTabs(): WorkspaceTab[];`
- method `getActiveTabId(): string;`
- method `getSecondaryTabId(): string;`
- method `getViewerElement(pane?: "primary" | "secondary"): VellumViewerElement | null;`

## Viewer 공개 이벤트

Workspace 자체 이벤트는 viewer-error와 viewer-diagnostic이다. 자식 패널에서 버블링한 이벤트와 구별한다. viewer-diagnostic은 발행 요소에 머무르며 외부 링크는 취소할 수 있다. 저장 및 내보내기는 다운로드 직전 알림이다.

- `document-load` · vellum-viewer.ts
- `document-close` · controllers/viewer-connect.ts
- `page-change` · vellum-viewer.ts
- `mask-authors-change` · controllers/author-alias.ts
- `mask-form-values-change` · components/form-layer-options.ts
- `vellum-pdf-save` · controllers/document-io.ts
- `vellum-xfdf-export` · controllers/document-io.ts
- `vellum-print-result` · controllers/print-interactive.ts
- `control-state-change` · controllers/viewer-commands.ts
- `vellum-external-link` · components/link-layer.ts
- `viewer-error` · controllers/load-failure.ts
- `viewer-diagnostic` · controllers/load-failure.ts

## 범위에서 제외한 항목

DOM과 Lit에서 상속한 기본 멤버 및 렌더링 훅은 플랫폼 책임이다. 정적 멤버는 인스턴스 API가 아니다. 접근 제한 또는 @internal 표시는 구현 세부 사항이다. 독립 패널의 자체 이벤트와 로컬 입력 이벤트(password-submit, vellum-encrypt-save, hwp-export)는 호스트의 공개 이벤트로 승격하지 않는다.

### private

- Shared.linkDomains
- Shared.genericNames
- Shared.genericTitle
- Viewer.engine
- Viewer.pendingPasswordSource
- Viewer.unsubscribe
- Viewer.loadEpoch
- Viewer.confirmations
- Viewer.emitError
- Viewer.renderer
- Viewer.linkOptions
- Viewer.scrollSync
- Viewer.touchGestures
- Viewer.search
- Viewer.annotations
- Viewer.authorAliases
- Viewer.uiCustomization
- Viewer.patch
- Viewer.mountRt
- Viewer.shellActions
- Viewer.updateUi
- Viewer.emit
- Viewer.resetCaches
- Viewer.setupObserver
- Viewer.refreshAfterDocumentChange
- Viewer.runPageMutation
- Viewer.triggerRerender
- Viewer.handleKeyDown
- Viewer.emitMutation
- Workspace.ws
- Workspace.maskedSlots
- Workspace.nextMaskedSlot
- Workspace.tabSources
- Workspace.notices
- Workspace.report
- Workspace.primary
- Workspace.secondary
- Workspace.closingSplit
- Workspace.session
- Workspace.reset
- Workspace.edits
- Workspace.afterSecondaryCapture
- Workspace.syncPrimaryAfterTabSwitch
- Workspace.syncSecondaryPane
- Workspace.onPrimaryLoad

### protected

- Shared.syncViewerOption
- Viewer.willUpdate
- Viewer.updated
- Workspace.syncViewerOption

### static

- Viewer.styles
- Workspace.styles

### @internal

- Viewer.viewerState
- Viewer.sidebarOpen
- Viewer.sidebarTab
- Viewer.searchOpen
- Viewer.signatureModalOpen
- Viewer.signatureReport
- Viewer.signaturePanelOpen
- Viewer.pdfLayers
- Viewer.pdfLayerLimitExceeded
- Viewer.pdfAttachments
- Viewer.encryptNotice
- Viewer.passwordModalOpen
- Viewer.passwordError
- Viewer.loadFailure
- Viewer.replyDrafts
- Viewer.warningsExpanded
- Viewer.warningsDismissed
- Viewer.redacting
- Viewer.viewMode
- Viewer.isRestoringSnapshot
- Viewer.getLoadEpoch
- Viewer.onWindowKeyDown
- Viewer.onActivateHost
- Viewer.initEngine

### Lit

- Viewer.connectedCallback
- Viewer.disconnectedCallback
- Viewer.render
- Workspace.connectedCallback
- Workspace.disconnectedCallback
- Workspace.render
