# Feature map

<!-- omh:feature pdf-viewing -->
## PDF 보기와 쪽 이동

PDF를 열어 쪽을 그리고, 확대·회전·쪽 이동을 하며 잘못된 파일은 오류로 알린다

- Files: ["packages/core/src/engine.ts","packages/core/src/adapters/pdf-wasm-adapter.ts","packages/ui/src/components/viewer-viewport.ts"]
- Evidence: ["tests/hosts/viewer-journey.spec.ts","tests/hosts/smoke.spec.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature text-search -->
## 검색과 글자 선택

문서에서 글자를 찾아 강조하고, 글자를 선택해 복사한다

- Files: ["packages/ui/src/controllers/search-controller.ts","packages/ui/src/components/text-layer.ts","packages/core/src/adapters/office-search.ts","packages/core/src/adapters/xlsx/xlsx-text-search.ts"]
- Evidence: ["tests/hosts/split-search.spec.ts","tests/hosts/office-table-copy.spec.ts","packages/ui/tests/search-controller.test.ts","tests/hosts/xlsx-page/office-search.spec.ts","tests/hosts/docx-page/header-search-separators.spec.ts"]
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

Word 문서의 문단·표·목록·그림·각주·머리글을 쪽으로 나눠 그린다

- Files: ["packages/core/src/adapters/docx/docx-adapter.ts","packages/core/src/adapters/docx/docx-parser.ts","packages/core/src/adapters/docx/docx-layout.ts","packages/core/src/adapters/docx/docx-renderer.ts","packages/core/src/adapters/docx/docx-table-layout.ts","packages/core/src/adapters/docx/docx-page/header-footer-lines.ts","packages/core/src/adapters/docx/docx-anchor.ts","packages/core/src/adapters/docx/docx-page/textbox.ts","packages/core/src/adapters/docx/docx-table/split-row.ts","packages/core/src/adapters/office-xml-normalize.ts"]
- Evidence: ["tests/hosts/docx-paragraph-borders.spec.ts","tests/hosts/docx-table-spacing.spec.ts","tests/hosts/docx-note-flow.spec.ts","packages/core/tests/docx-parser.test.ts","tests/hosts/docx-para/numbering.spec.ts","tests/hosts/docx-table/band-rows.spec.ts","tests/hosts/docx-page/page-number-format.spec.ts","tests/hosts/docx-page/header-anchor.spec.ts","tests/hosts/docx-page/header-table-wrap.spec.ts","tests/hosts/docx-page/textbox-table.spec.ts","tests/hosts/docx-table/nested-tall-split.spec.ts","tests/hosts/docx-table/exact-clip.spec.ts","tests/hosts/docx-para/auto-script-spacing.spec.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature xlsx-viewing -->
## XLSX 보기

Excel 시트의 셀 서식·표시 형식·도형·링크를 그린다

- Files: ["packages/core/src/adapters/xlsx/xlsx-adapter.ts","packages/core/src/adapters/xlsx/xlsx-parser.ts","packages/core/src/adapters/xlsx/xlsx-renderer.ts","packages/core/src/adapters/xlsx/xlsx-drawings.ts","packages/core/src/adapters/xlsx/xlsx-page/pivot-tables.ts"]
- Evidence: ["tests/hosts/xlsx-cell-text.spec.ts","tests/hosts/xlsx-table-style.spec.ts","packages/core/tests/xlsx-parser.test.ts","tests/hosts/xlsx-cell/general-fit.spec.ts","tests/hosts/xlsx-page/pivot-style.spec.ts","tests/hosts/xlsx-page/smart-art.spec.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature pptx-viewing -->
## PPTX 보기

PowerPoint 슬라이드의 글·도형·표·그림을 그린다

- Files: ["packages/core/src/adapters/pptx/pptx-adapter.ts","packages/core/src/adapters/pptx/pptx-parser.ts","packages/core/src/adapters/pptx/pptx-renderer.ts","packages/core/src/adapters/pptx/pptx-shape/custom-table-style.ts","packages/core/src/adapters/pptx/pptx-text/paragraph-lines.ts","packages/core/src/adapters/pptx/pptx-shape/placeholder-paint.ts","packages/core/src/adapters/pptx/pptx-text/shadowed-shape.ts"]
- Evidence: ["tests/hosts/slide-text-layout.spec.ts","tests/hosts/pptx-table-paint.spec.ts","packages/core/tests/pptx-adapter.test.ts","tests/hosts/pptx-text/run-booleans.spec.ts","tests/hosts/pptx-shape/linear-rgb.spec.ts","tests/hosts/pptx-text/upright-clip.spec.ts","tests/hosts/pptx-text/shared-jump-links.spec.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature office-charts -->
## Office 차트

PPTX·XLSX·DOCX의 막대·꺾은선·원형 차트를 축과 범례와 함께 그린다

- Files: ["packages/core/src/adapters/office-chart-parser.ts","packages/core/src/adapters/office-chart-render.ts","packages/core/src/adapters/office-chart-axes.ts","packages/core/src/adapters/office-chart/axis-crossing.ts","packages/core/src/adapters/office-chart/plot-support.ts"]
- Evidence: ["packages/core/tests/phase101-3-office-charts.test.ts","packages/core/tests/phase101-4-office-charts-polish.test.ts","tests/hosts/chart/axis-crossing.spec.ts","tests/hosts/chart/value-axis-ticks.spec.ts","tests/hosts/chart/line-clipping.spec.ts","tests/hosts/chart/horizontal-line-combo.spec.ts"]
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

TIFF 등 이미지, EML·MSG 메일, DXF, DICOM, glTF·IFC 파일을 연다

- Files: ["packages/core/src/adapters/image-adapter.ts","packages/core/src/adapters/email-adapter.ts","packages/core/src/adapters/dxf-adapter.ts","packages/core/src/adapters/dicom-adapter.ts"]
- Evidence: ["packages/core/tests/batch2-format-adapters.test.ts","packages/core/tests/email-body-fidelity.test.ts"]
- Removed: false
<!-- /omh:feature -->


<!-- omh:feature printing -->
## 인쇄

문서의 고른 쪽을 주석과 함께 인쇄하고 너무 크면 미리 안내한다

- Files: ["packages/ui/src/controllers/print-controller.ts","packages/ui/src/controllers/print-renderer.ts","packages/core/src/adapters/xlsx/xlsx-page/print-pagination.ts","packages/ui/src/controllers/print-plan.ts"]
- Evidence: ["packages/ui/tests/print-controller.test.ts","tests/e2e/annotation-print-size.spec.ts","packages/core/tests/xlsx-page/print-pagination.test.ts","packages/core/tests/xlsx-page/print-budget.test.ts"]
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
