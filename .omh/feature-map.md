# Feature map

<!-- omh:feature pdf-viewing -->
## PDF 보기와 쪽 이동

PDF를 열어 쪽을 그리고, 문서 아래 막대로 확대·회전·쪽 이동을, 위쪽 막대와 더보기 메뉴로 저장·테마 변경을 하며 잘못된 파일은 오류로 알린다

- Files: ["packages/core/src/engine.ts","packages/core/src/adapters/pdf-wasm-adapter.ts","packages/ui/src/components/viewer-viewport.ts","packages/ui/src/components/viewer-toolbar.ts","packages/ui/src/components/viewer-dock.ts","packages/ui/src/components/viewer-more-menu.ts"]
- Evidence: ["tests/hosts/viewer-journey.spec.ts","tests/hosts/smoke.spec.ts","tests/hosts/viewer-bar.spec.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature text-search -->
## 검색과 글자 선택

문서에서 글자를 찾아 강조하고, 글자를 선택해 복사한다

- Files: ["packages/ui/src/controllers/search-controller.ts","packages/ui/src/components/text-layer.ts","packages/core/src/adapters/office-search.ts","packages/core/src/adapters/xlsx/xlsx-text-search.ts","packages/core/src/worker/pdfium-text-skew.ts"]
- Evidence: ["tests/hosts/split-search.spec.ts","tests/hosts/office-table-copy.spec.ts","packages/ui/tests/search-controller.test.ts","tests/hosts/xlsx-page/office-search.spec.ts","tests/hosts/docx-page/header-search-separators.spec.ts","tests/hosts/xlsx-cell/pdf-turned-selection.spec.ts","tests/hosts/xlsx-page/whole-span-search.spec.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature annotations -->
## 주석과 검토

형광펜·도형·메모를 달고 답글로 검토하며 XFDF로 주고받는다

- Files: ["packages/ui/src/components/annotation-layer.ts","packages/ui/src/components/annotation-review-panel.ts","packages/core/src/engine-xfdf.ts"]
- Evidence: ["tests/hosts/thread-delete.spec.ts","tests/hosts/xfdf-counts.spec.ts","packages/core/tests/annotations.test.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature pdf-forms -->
## PDF 양식

PDF 양식을 채우고 저장하며 새 양식 칸을 만든다

- Files: ["packages/ui/src/components/form-layer.ts","packages/core/src/form-builder.ts","packages/core/src/worker/pdfium-forms.ts"]
- Evidence: ["tests/hosts/pdf-custom-choice.spec.ts","tests/hosts/pdf-maxlength.spec.ts","packages/core/tests/form-builder.test.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature pdf-page-editing -->
## PDF 쪽 편집과 합치기

쪽을 돌리고 지우고 옮기며 PDF를 합치거나 일부 쪽을 뽑아낸다

- Files: ["packages/core/src/engine-pdf-ops.ts","packages/core/src/worker/pdf-worker-page-ops.ts"]
- Evidence: ["tests/hosts/merge-copies.spec.ts","tests/hosts/merge-comments.spec.ts","packages/core/tests/page-ops.test.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature redaction -->
## 마스킹

고른 영역이나 검색 결과의 내용을 PDF에서 실제로 없앤다

- Files: ["packages/core/src/worker/pdfium-redaction.ts","packages/core/src/redaction-verify.ts"]
- Evidence: ["packages/core/tests/batch-a-redaction-security.test.ts","packages/core/tests/batch26-redaction-security.test.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature signatures-encryption -->
## 서명과 암호화

전자 서명을 확인하고 서명 그림을 넣으며 암호로 보호된 PDF를 열고 저장한다

- Files: ["packages/core/src/signature-verify-policy.ts","packages/core/src/pdf-encryption.ts","crates/vellum-core/src/signature_verify.rs"]
- Evidence: ["tests/hosts/signature-rotation.spec.ts","packages/core/tests/pdf-encryption.test.ts","crates/vellum-core/tests/signature_verify.rs"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature docx-viewing -->
## DOCX 보기

Word 문서의 문단·표·목록·그림·수식·각주·머리글을 Word와 같은 줄 높이·줄바꿈·쪽 나누기 규칙으로 그리고, 문서 안 링크를 따라간다

- Files: ["packages/core/src/adapters/docx/docx-adapter.ts","packages/core/src/adapters/docx/docx-parser.ts","packages/core/src/adapters/docx/docx-layout.ts","packages/core/src/adapters/docx/docx-renderer.ts","packages/core/src/adapters/docx/docx-table-layout.ts","packages/core/src/adapters/docx/docx-page/header-footer-lines.ts","packages/core/src/adapters/docx/docx-anchor.ts","packages/core/src/adapters/docx/docx-page/textbox.ts","packages/core/src/adapters/docx/docx-table/split-row.ts","packages/core/src/adapters/office-xml-normalize.ts","packages/core/src/adapters/docx/docx-page/header/table-layout.ts","packages/core/src/adapters/office-math/box.ts"]
- Evidence: ["tests/hosts/docx-paragraph-borders.spec.ts","tests/hosts/docx-table-spacing.spec.ts","tests/hosts/docx-note-flow.spec.ts","packages/core/tests/docx-parser.test.ts","tests/hosts/docx-para/numbering.spec.ts","tests/hosts/docx-table/band-rows.spec.ts","tests/hosts/docx-page/page-number-format.spec.ts","tests/hosts/docx-page/header-anchor.spec.ts","tests/hosts/docx-page/header-table-wrap.spec.ts","tests/hosts/docx-page/textbox-table.spec.ts","tests/hosts/docx-table/nested-tall-split.spec.ts","tests/hosts/docx-table/exact-clip.spec.ts","tests/hosts/docx-para/auto-script-spacing.spec.ts","tests/hosts/docx-header/header-table-format.spec.ts","tests/hosts/docx-notes/note-table.spec.ts","tests/hosts/office-math/stacked-fraction.spec.ts","tests/hosts/docx-page/column-balance.spec.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature xlsx-viewing -->
## XLSX 보기

Excel 시트의 셀 서식·표시 형식·도형·SmartArt·링크를 그리고, 스크롤해도 고정한 행과 열을 남긴다

- Files: ["packages/core/src/adapters/xlsx/xlsx-adapter.ts","packages/core/src/adapters/xlsx/xlsx-parser.ts","packages/core/src/adapters/xlsx/xlsx-renderer.ts","packages/core/src/adapters/xlsx/xlsx-drawings.ts","packages/core/src/adapters/xlsx/xlsx-page/pivot-tables.ts","packages/core/src/adapters/xlsx/xlsx-page/frozen-pane.ts","packages/ui/src/components/xlsx-frozen-pane.ts"]
- Evidence: ["tests/hosts/xlsx-cell-text.spec.ts","tests/hosts/xlsx-table-style.spec.ts","packages/core/tests/xlsx-parser.test.ts","tests/hosts/xlsx-cell/general-fit.spec.ts","tests/hosts/xlsx-page/pivot-style.spec.ts","tests/hosts/xlsx-page/smart-art.spec.ts","tests/hosts/xlsx-page/frozen-panes.spec.ts","tests/hosts/xlsx-page/saved-smart-art.spec.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature pptx-viewing -->
## PPTX 보기

PowerPoint 슬라이드의 글·도형·표·그림을 그리고, 파일에 든 소리와 동영상을 누르면 재생한다

- Files: ["packages/core/src/adapters/pptx/pptx-adapter.ts","packages/core/src/adapters/pptx/pptx-parser.ts","packages/core/src/adapters/pptx/pptx-renderer.ts","packages/core/src/adapters/pptx/pptx-shape/custom-table-style.ts","packages/core/src/adapters/pptx/pptx-text/paragraph-lines.ts","packages/core/src/adapters/pptx/pptx-shape/placeholder-paint.ts","packages/core/src/adapters/pptx/pptx-text/shadowed-shape.ts","packages/ui/src/components/media-layer.ts","packages/core/src/adapters/pptx/pptx-shape/embedded-media.ts"]
- Evidence: ["tests/hosts/slide-text-layout.spec.ts","tests/hosts/pptx-table-paint.spec.ts","packages/core/tests/pptx-adapter.test.ts","tests/hosts/pptx-text/run-booleans.spec.ts","tests/hosts/pptx-shape/linear-rgb.spec.ts","tests/hosts/pptx-text/upright-clip.spec.ts","tests/hosts/pptx-text/shared-jump-links.spec.ts","tests/hosts/pptx-media/playback.spec.ts","tests/hosts/pptx-shape/edge-effects.spec.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature office-charts -->
## Office 차트

PPTX·XLSX·DOCX의 막대·꺾은선·영역·분산·원형 차트를 축·범례·추세선·오차 막대·데이터 표와 함께 그린다

- Files: ["packages/core/src/adapters/office-chart-parser.ts","packages/core/src/adapters/office-chart-render.ts","packages/core/src/adapters/office-chart-axes.ts","packages/core/src/adapters/office-chart/axis-crossing.ts","packages/core/src/adapters/office-chart/plot-support.ts","packages/core/src/adapters/office-chart/extras/index.ts","packages/core/src/adapters/office-chart/plots/area.ts"]
- Evidence: ["packages/core/tests/phase101-3-office-charts.test.ts","packages/core/tests/phase101-4-office-charts-polish.test.ts","tests/hosts/chart/axis-crossing.spec.ts","tests/hosts/chart/value-axis-ticks.spec.ts","tests/hosts/chart/line-clipping.spec.ts","tests/hosts/chart/horizontal-line-combo.spec.ts","tests/hosts/chart-extras/trendline.spec.ts","tests/hosts/chart-extras/error-bars.spec.ts","tests/hosts/chart-locale/notice.spec.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature hwp-viewing -->
## HWP 보기와 편집

HWP·HWPX·HML 문서를 열고 고쳐 PDF로 내보낸다

- Files: ["packages/core/src/adapters/hwp-adapter.ts","packages/ui/src/components/hwp-editor.ts"]
- Evidence: ["tests/e2e/hwp-viewer.spec.ts","packages/core/tests/hwp-adapter.test.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature media-formats -->
## 이미지·메일·CAD·DICOM 보기

TIFF 등 이미지, EML·MSG 메일, DXF, DICOM, glTF·IFC 파일을 열고, 메일에 첨부된 파일을 내려받는다

- Files: ["packages/core/src/adapters/image-adapter.ts","packages/core/src/adapters/email-adapter.ts","packages/core/src/adapters/dxf-adapter.ts","packages/core/src/adapters/dicom-adapter.ts","packages/core/src/adapters/msg-embedded.ts","packages/ui/src/components/attachment-panel.ts"]
- Evidence: ["packages/core/tests/batch2-format-adapters.test.ts","packages/core/tests/email-body-fidelity.test.ts","tests/hosts/xlsx-cell/mail-attachments.spec.ts","tests/hosts/xlsx-cell/msg-attached-download.spec.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature printing -->
## 인쇄

문서의 고른 쪽을 주석, 시트 머리글·바닥글과 함께 인쇄하고 저장된 맞춤 설정을 따르며, 너무 크면 미리 안내한다

- Files: ["packages/ui/src/controllers/print-controller.ts","packages/ui/src/controllers/print-renderer.ts","packages/core/src/adapters/xlsx/xlsx-page/print-pagination.ts","packages/ui/src/controllers/print-plan.ts","packages/core/src/adapters/xlsx/xlsx-page/header-footer-draw.ts"]
- Evidence: ["packages/ui/tests/print-controller.test.ts","tests/e2e/annotation-print-size.spec.ts","packages/core/tests/xlsx-page/print-pagination.test.ts","packages/core/tests/xlsx-page/print-budget.test.ts","tests/hosts/xlsx-page/fit-print.spec.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature workspace-tabs -->
## 여러 문서 작업 공간

여러 문서를 탭과 분할 화면으로 열고 탭마다 편집 상태를 지킨다

- Files: ["packages/ui/src/workspace.ts","packages/ui/src/components/vellum-workspace.ts"]
- Evidence: ["tests/hosts/workspace-journey.spec.ts","tests/hosts/tab-view.spec.ts","tests/hosts/tab-close.spec.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature framework-wrappers -->
## 프레임워크 래퍼

React·Vue·Angular·Svelte에서 같은 뷰어를 컴포넌트로 쓴다

- Files: ["tools/wrapper-generator/index.mjs","packages/react/src/index.ts","packages/vue/src/index.ts"]
- Evidence: ["tests/hosts/viewer.spec.ts","tests/hosts/targets.mjs","tests/contract/consumer.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature document-tools-panel -->
## 문서 도구 패널과 좁은 화면 배치

더보기 메뉴에서 레이어·첨부파일·측정·비교·보안을 문서 옆 패널로 열고, 분할 창·태블릿·휴대폰에서는 패널과 막대가 화면에 맞게 바뀐다

- Files: ["packages/ui/src/components/tools-hub-panel.ts","packages/ui/src/components/side-panels.ts","packages/ui/src/components/sheet-tabs.ts","packages/ui/src/components/phone-bar.ts","packages/ui/src/styles/panel-styles.ts","packages/ui/src/styles/small-view-styles.ts"]
- Evidence: ["tests/hosts/panels-and-phone.spec.ts","tests/hosts/tools-dismiss.spec.ts"]
- Removed: false
<!-- /omh:feature -->
