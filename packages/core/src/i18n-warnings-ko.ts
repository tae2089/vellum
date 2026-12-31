import {
  documentWarnings,
  fillWarningTemplate,
  makeWarningTemplateMatcher,
} from "./document-warnings.js";
import type { VellumUiMessages } from "./i18n.js";

// Keep the public English strings emitted by adapters untouched. These templates are presentation only.
const warningTemplates = [
  [
    'Sheet "{sheet}" contains threaded comments which are not yet supported.',
    "시트 “{sheet}”의 스레드 댓글은 아직 지원하지 않습니다.",
  ],
  [
    'Sheet "{sheet}": unsupported form control "{kind}".',
    "시트 “{sheet}”: 양식 컨트롤 “{kind}”은 지원하지 않습니다.",
  ],
  [
    'Sheet "{sheet}" truncated: omitted {nCount} cell(s) beyond display limit.',
    "시트 “{sheet}”의 표시 한도를 넘은 셀 {nCount}개를 생략했습니다.",
  ],
  [
    'Sheet "{sheet}" skipped {nCount} duplicate or overlapping merge range(s).',
    "시트 “{sheet}”에서 중복 또는 겹치는 병합 범위 {nCount}개를 건너뛰었습니다.",
  ],
  [
    'Sheet "{sheet}" truncated: omitted {nCount} merge range(s) beyond sheet merge cap.',
    "시트 “{sheet}”에서 병합 한도를 넘은 범위 {nCount}개를 생략했습니다.",
  ],
  [
    'Sheet "{sheet}": {nCount} formula cell(s) have no saved result and are shown blank. Recalculate and save the file in a spreadsheet app to see them.',
    "시트 “{sheet}”의 수식 셀 {nCount}개는 저장된 결과가 없어 빈칸으로 표시합니다. 스프레드시트 앱에서 다시 계산한 후 저장하세요.",
  ],
  [
    'Sheet "{sheet}": {nCount} sparkline(s) not drawn because the data range cannot be read (e.g. "{range}").',
    "시트 “{sheet}”에서 데이터 범위(예: “{range}”)를 읽을 수 없어 스파크라인 {nCount}개를 표시하지 않습니다.",
  ],
  [
    "Skipped {nCount} number format(s) exceeding Excel limits (max length {nLength}, max int/frac digits {nInt}/{nFrac}).",
    "Excel 한도(최대 길이 {nLength}, 정수/소수 자릿수 {nInt}/{nFrac})를 초과한 숫자 서식 {nCount}개를 건너뛰었습니다.",
  ],
  [
    'Sheet "{sheet}": unsupported conditional formatting rule "{rule}".',
    "시트 “{sheet}”: 조건부 서식 규칙 “{rule}”을 지원하지 않습니다.",
  ],
  [
    'Sheet "{sheet}": unsupported conditional formatting operator "{operator}".',
    "시트 “{sheet}”: 조건부 서식 연산자 “{operator}”를 지원하지 않습니다.",
  ],
  [
    'Sheet "{sheet}": unsupported conditional formatting expression "{formula}".',
    "시트 “{sheet}”: 조건부 서식 식 “{formula}”를 지원하지 않습니다.",
  ],
  [
    'Sheet "{sheet}": unsupported conditional formatting formula "{formula}".',
    "시트 “{sheet}”: 조건부 서식 수식 “{formula}”를 지원하지 않습니다.",
  ],
  [
    'Unsupported cellIs conditional formula: "{formula}"',
    "지원하지 않는 셀 값 조건부 수식: “{formula}”",
  ],
  [
    'Sheet "{sheet}": skipped {object} outside Excel limits ({nCols} cols, {nRows} rows).',
    "시트 “{sheet}”에서 Excel 한도({nCols}열, {nRows}행) 밖의 개체를 건너뛰었습니다: {object}",
  ],
  [
    'Sheet "{sheet}": skipped {object} at row {nRow} (exceeds empty-page expansion cap at row {nCap}).',
    "시트 “{sheet}”에서 빈 쪽 확장 한도({nCap}행)를 넘은 {nRow}행의 개체를 건너뛰었습니다: {object}",
  ],
  [
    "Drawing object skipped: anchor position (col {nStartCol}..{nEndCol}, row {nStartRow}..{nEndRow}) exceeds Excel limits ({nCols} cols, {nRows} rows).",
    "드로잉 위치(열 {nStartCol}~{nEndCol}, 행 {nStartRow}~{nEndRow})가 Excel 한도({nCols}열, {nRows}행)를 초과해 건너뛰었습니다.",
  ],
  ["Embedded worksheet image missing: {path}", "워크시트에 포함된 그림을 찾을 수 없습니다: {path}"],
  ["Embedded chart missing: {path}", "포함된 차트를 찾을 수 없습니다: {path}"],
  ["Unsupported or empty chart: {path}", "지원하지 않거나 비어 있는 차트: {path}"],
  ["Drawing XML missing: {path}", "드로잉 XML을 찾을 수 없습니다: {path}"],
  ["Chart skipped ({path}): {reason}", "차트를 건너뛰었습니다({path}): {reason}"],
  ["Chart skipped: {reason}", "차트를 건너뛰었습니다: {reason}"],
  ["Chart ({path}): {reason}", "차트({path}): {reason}"],
  ["Chart: {reason}", "차트: {reason}"],
  [
    "Omitted {nCount} of the chart's category levels because the limit is {nLimit} per series.",
    "계열당 {nLimit}단계 한도를 넘어 차트 범주 {nCount}단계를 생략했습니다.",
  ],
  [
    "Chart data point index {index} exceeds limit (0..{nMax}).",
    "차트 데이터 점 인덱스 {index}이(가) 한도(0..{nMax})를 넘었습니다.",
  ],
  [
    "Chart series point count {nCount} exceeds limit ({nLimit}).",
    "차트 계열의 데이터 점 {nCount}개가 한도({nLimit})를 넘었습니다.",
  ],
  [
    "Chart total point count exceeds limit ({nLimit}).",
    "차트의 전체 데이터 점 수가 한도({nLimit})를 넘었습니다.",
  ],
  [
    "Chart series count {nCount} exceeds limit ({nLimit}).",
    "차트의 계열 {nCount}개가 한도({nLimit})를 넘었습니다.",
  ],
  ["Skipped {nCount} hidden slide(s).", "숨긴 슬라이드 {nCount}장을 건너뛰었습니다."],
  [
    "Skipped {nCount} duplicate slide reference(s).",
    "중복 슬라이드 참조 {nCount}개를 건너뛰었습니다.",
  ],
  [
    'Skipped oversized unreferenced media "{path}".',
    "크기 한도를 넘고 참조되지 않는 미디어 “{path}”을 건너뛰었습니다.",
  ],
  ['Skipped media "{path}": {reason}', "미디어 “{path}”을 건너뛰었습니다: {reason}"],
  ["Missing embedded image: {path}", "포함된 그림을 찾을 수 없습니다: {path}"],
  ["Unsupported EMF image format: {path}", "EMF 그림 형식을 지원하지 않습니다: {path}"],
  ["Unsupported WMF image format: {path}", "WMF 그림 형식을 지원하지 않습니다: {path}"],
  ["Corrupt or unsupported image: {path}", "손상되었거나 지원하지 않는 그림: {path}"],
  [
    "Image {path} ({nWidth}x{nHeight}, {nPixels} pixels) exceeds per-document Office image memory cap ({nLimit} pixels).",
    "그림 {path}({nWidth}×{nHeight}, {nPixels}픽셀)이 문서의 그림 메모리 한도({nLimit}픽셀)를 초과합니다.",
  ],
  [
    "Canvas render dimensions for {format} were clamped from {dOldWidth}x{dOldHeight} to {dWidth}x{dHeight} (max {nSide}px side, {nPixels} pixels).",
    "{format} 캔버스 크기를 {dOldWidth}×{dOldHeight}에서 {dWidth}×{dHeight}로 줄였습니다(한 변 최대 {nSide}px, 최대 {nPixels}픽셀).",
  ],
  [
    "Declared {format} page size ({dOldWidth}x{dOldHeight}pt) is invalid and was adjusted to {dWidth}x{dHeight}pt.",
    "{format} 문서의 쪽 크기({dOldWidth}×{dOldHeight}pt)가 유효하지 않아 {dWidth}×{dHeight}pt로 조정했습니다.",
  ],
  [
    "Declared {format} page size ({dOldWidth}x{dOldHeight}pt) was adjusted to minimum {dWidth}x{dHeight}pt.",
    "{format} 문서의 쪽 크기({dOldWidth}×{dOldHeight}pt)를 최소 {dWidth}×{dHeight}pt로 조정했습니다.",
  ],
  [
    "Declared {format} page size ({dOldWidth}x{dOldHeight}pt) exceeds max {dLimit}pt and was scaled to {dWidth}x{dHeight}pt.",
    "{format} 문서의 쪽 크기({dOldWidth}×{dOldHeight}pt)가 최대 {dLimit}pt를 넘어 {dWidth}×{dHeight}pt로 줄였습니다.",
  ],
  [
    "DOCX hyperlink exceeded maximum length ({nLimit}) and was omitted.",
    "DOCX 링크 길이 한도({nLimit}자)를 초과한 링크를 생략했습니다.",
  ],
  [
    "DOCX unique hyperlink limit ({nLimit}) reached — additional links were omitted.",
    "DOCX 고유 링크 한도({nLimit}개)에 도달해 추가 링크를 생략했습니다.",
  ],
  [
    "DOCX text run limit ({nLimit}) reached — remaining runs were truncated.",
    "DOCX 텍스트 런 한도({nLimit}개)에 도달해 나머지 런을 잘랐습니다.",
  ],
  [
    'Unsupported DOCX page number format "{style}" — falling back to decimal.',
    "지원하지 않는 DOCX 쪽 번호 형식 “{style}”을 십진수로 표시합니다.",
  ],
  [
    'Unsupported DOCX list number format "{style}" — falling back to decimal.',
    "지원하지 않는 DOCX 목록 번호 형식 “{style}”을 십진수로 표시합니다.",
  ],
  [
    "DOCX list marker truncated to {nLimit} characters.",
    "DOCX 목록 표식을 {nLimit}자로 잘랐습니다.",
  ],
  [
    'DOCX style inheritance depth exceeded limit ({nLimit}) at "{style}" — applied default style.',
    "DOCX 스타일 “{style}”의 상속 깊이가 한도({nLimit})를 넘어 기본 스타일을 적용했습니다.",
  ],
  [
    'DOCX style inheritance cycle detected at "{style}" — applied default style.',
    "DOCX 스타일 “{style}”에 순환 상속이 있어 기본 스타일을 적용했습니다.",
  ],
  [
    'DOCX table style inheritance {reason} at "{style}".',
    "DOCX 표 스타일 “{style}”의 상속 문제: {reason}.",
  ],
  [
    "Unsupported DOCX altChunk ({target}) omitted.",
    "지원하지 않는 DOCX 외부 문서 조각({target})을 생략했습니다.",
  ],
  [
    "PDF export skipped image exceeding decoded byte limit: {path} ({reason})",
    "PDF 내보내기: 디코딩 한도를 초과한 그림을 건너뛰었습니다: {path} ({reason})",
  ],
  [
    "PDF export skipped unembeddable image: {path}",
    "PDF 내보내기: 포함할 수 없는 그림을 건너뛰었습니다: {path}",
  ],
  [
    "Page {nPage} uses Type 3 fonts and was turned into an image: none of its text can be searched, selected or copied any more.",
    "{nPage}쪽은 Type 3 글꼴 때문에 이미지로 바뀌어 글자를 검색·선택·복사할 수 없습니다.",
  ],
  [
    "Page {nPage} removed {nCount} object(s) wholly because partial redaction was unavailable.",
    "{nPage}쪽은 일부만 삭제할 수 없어 개체 {nCount}개를 통째로 지웠습니다.",
  ],
  [
    "Redacted information may remain in a note on page {nPage}.",
    "{nPage}쪽 메모에 삭제한 정보가 남아 있을 수 있습니다.",
  ],
  [
    "Redacted information may remain in a form field on page {nPage}.",
    "{nPage}쪽 입력 칸에 삭제한 정보가 남아 있을 수 있습니다.",
  ],
  [
    "Redacted information may remain in a link on page {nPage}.",
    "{nPage}쪽 링크에 삭제한 정보가 남아 있을 수 있습니다.",
  ],
  [
    "Redacted information may remain in a bookmark on page {nPage}.",
    "{nPage}쪽 책갈피에 삭제한 정보가 남아 있을 수 있습니다.",
  ],
  [
    "Redacted information may remain in an embedded attachment on page {nPage}.",
    "{nPage}쪽 첨부 파일에 삭제한 정보가 남아 있을 수 있습니다.",
  ],
  [
    "Redacted information may remain in a pattern on page {nPage}.",
    "{nPage}쪽 무늬에 삭제한 정보가 남아 있을 수 있습니다.",
  ],
  [
    "Scrubbed {nCount} marked-content Alt/ActualText entry inside compressed stream.",
    "압축된 본문의 대체 텍스트 {nCount}개에서 삭제한 정보를 지웠습니다.",
  ],
  [
    "Scrubbed {nCount} marked-content Alt/ActualText entries inside compressed stream.",
    "압축된 본문의 대체 텍스트 {nCount}개에서 삭제한 정보를 지웠습니다.",
  ],
  [
    "Scrubbed {nCount} marked-content Alt/ActualText entry inside content-stream marked content.",
    "본문의 대체 텍스트 {nCount}개에서 삭제한 정보를 지웠습니다.",
  ],
  [
    "Scrubbed {nCount} marked-content Alt/ActualText entries inside content-stream marked content.",
    "본문의 대체 텍스트 {nCount}개에서 삭제한 정보를 지웠습니다.",
  ],
  [
    "Scrubbed {nCount} accessibility Alt/ActualText metadata entry matching redacted text.",
    "접근성 대체 텍스트 {nCount}개에서 삭제한 정보를 지웠습니다.",
  ],
  [
    "Scrubbed {nCount} accessibility Alt/ActualText metadata entries matching redacted text.",
    "접근성 대체 텍스트 {nCount}개에서 삭제한 정보를 지웠습니다.",
  ],
] as const;

const matchers = warningTemplates.map(([english]) => ({
  english,
  match: makeWarningTemplateMatcher(english),
}));

/** A reason quoted inside a warning is a sentence of its own; unknown ones stay (#3386). */
function translated(values: ReadonlyMap<string, string>, messages: VellumUiMessages) {
  const reason = values.get("reason");
  const known = reason === undefined ? undefined : formatOfficeWarning(reason, messages);
  return known === undefined ? values : new Map([...values, ["reason", known]]);
}

/** Translate supported Office and PDF operation warnings only when the message bundle opts in. */
export function formatOfficeWarning(
  warning: string,
  messages: VellumUiMessages,
): string | undefined {
  const translations = messages.documentWarningMessages;
  if (!translations) return undefined;
  for (const { english, match } of matchers) {
    if (!Object.hasOwn(translations, english)) continue;
    const values = match(warning);
    if (values) return fillWarningTemplate(translations[english], translated(values, messages));
  }
  return undefined;
}

export const koreanWarnings = {
  ...Object.fromEntries(warningTemplates),
  "Embedded worksheet image is missing relationship ID.":
    "워크시트에 포함된 그림의 관계 ID가 없습니다.",
  "Some conditional formatting formulas were truncated because they exceeded the length limit.":
    "길이 한도를 초과한 일부 조건부 서식 수식을 잘랐습니다.",
  "PPTX picture bullet (a:buBlip) could not be resolved; using fallback bullet.":
    "PPTX 그림 글머리 기호(a:buBlip)를 찾을 수 없어 대체 기호를 표시합니다.",
  "Some DOCX header or footer shapes and embedded objects are not shown.":
    "DOCX 머리글과 바닥글의 일부 도형과 포함된 개체는 표시하지 않습니다.",
  "Unsupported legacy VML picture omitted.": "지원하지 않는 이전 형식의 VML 그림을 생략했습니다.",
  "Custom geometry (a:custGeom) is missing a:pathLst; skipped fallback fill.":
    "사용자 지정 도형(a:custGeom)에 a:pathLst가 없어 대체 채우기를 생략했습니다.",
  "Custom geometry (a:custGeom) contains unsupported or unparseable path commands; skipped fallback fill.":
    "사용자 지정 도형(a:custGeom)에 지원하지 않거나 읽을 수 없는 경로 명령이 있어 대체 채우기를 생략했습니다.",
  "Invalid custom geometry path (a:custGeom); skipped fill.":
    "잘못된 사용자 지정 도형 경로(a:custGeom)로 채우기를 생략했습니다.",
  "PPTX math equation (a14:m) could not be rendered; displaying fallback text.":
    "PPTX 수식(a14:m)을 그릴 수 없어 대체 텍스트를 표시합니다.",
  "PPTX math equation (a14:m) contains partially unsupported syntax.":
    "PPTX 수식(a14:m)에 지원하지 않는 구문이 일부 있습니다.",
  "PPTX math equation (a14:m) could not be rendered and has no fallback text.":
    "PPTX 수식(a14:m)을 그릴 수 없고 대체 텍스트도 없습니다.",
  "PDF export: no embedded CJK font available for non-ASCII text.":
    "PDF 내보내기: ASCII 이외의 문자를 표시할 수 있는 내장 CJK 글꼴이 없습니다.",
  "Cleared PDF document /Info metadata during redaction.":
    "영구 삭제 적용 중 PDF 문서 정보(/Info)를 비웠습니다.",
  "Cleared PDF XMP /Metadata streams during redaction.":
    "영구 삭제 적용 중 PDF XMP 메타데이터(/Metadata)를 비웠습니다.",
  "Document metadata (/Info, XMP /Metadata) was preserved and may still contain redacted information.":
    "문서 정보(/Info, XMP /Metadata)를 유지했으므로 삭제한 정보가 남아 있을 수 있습니다.",
  "Redacted information may remain in PDF bookmarks (/Outlines).":
    "PDF 책갈피(/Outlines)에 삭제한 정보가 남아 있을 수 있습니다.",
  "Redacted information may remain in a note.": "메모에 삭제한 정보가 남아 있을 수 있습니다.",
  "Redacted information may remain in a form field.":
    "입력 칸에 삭제한 정보가 남아 있을 수 있습니다.",
  "Redacted information may remain in a link.": "링크에 삭제한 정보가 남아 있을 수 있습니다.",
  "Redacted information may remain in an embedded attachment.":
    "첨부 파일에 삭제한 정보가 남아 있을 수 있습니다.",
  "Redacted information may remain in a pattern.": "무늬에 삭제한 정보가 남아 있을 수 있습니다.",
  "Compressed content stream could not be decoded for marked-content review.":
    "압축된 본문 일부를 읽지 못해, 대체 텍스트에 삭제한 정보가 남아 있는지 확인하지 못했습니다.",
  "Content stream could not be tokenized for marked-content Alt/ActualText scrubbing.":
    "본문 일부를 해석하지 못해, 대체 텍스트에 삭제한 정보가 남아 있는지 확인하지 못했습니다.",
  "Residual redacted bytes detected in non-body PDF structures.":
    "본문 밖 PDF 구조에 삭제한 정보가 남아 있을 수 있습니다.",
  [documentWarnings.pptxEffects]:
    "PPTX 도형의 그림자, 네온, 반사, 부드러운 가장자리 효과 일부가 표시되지 않습니다.",
  [documentWarnings.pptxAutoNum]:
    "일부 PPTX 목록 번호 형식을 지원하지 않아 아라비아 숫자로 표시합니다.",
  [documentWarnings.pptxPreset]: "지원하지 않는 PPTX 도형 일부를 사각형으로 표시합니다.",
  [documentWarnings.pptxUnsupportedMedia]:
    "이 프레젠테이션에는 뷰어에서 재생할 수 없는 동영상 또는 오디오가 포함되어 있습니다.",
  [documentWarnings.docxPictureBullet]:
    "DOCX 그림 글머리표를 지원하지 않아 일반 글머리표로 표시합니다.",
  [documentWarnings.officeNoVisiblePages]:
    "이 Office 문서에는 표시하거나 인쇄할 페이지가 없습니다.",
  [documentWarnings.xlsxConnector]: "시트의 연결선 도형을 지원하지 않아 표시하지 않습니다.",
  [documentWarnings.xlsxSmartArt]:
    "이 통합 문서의 SmartArt 다이어그램을 지원하지 않아 대신 자리 표시자를 표시합니다.",
  [documentWarnings.xlsxSheetBackground]: "시트 배경 그림을 표시하지 못했습니다.",
  [documentWarnings.xlsxInCellImage]: "셀에 배치한 그림 일부를 지원하지 않아 표시하지 않습니다.",
  [documentWarnings.xlsxFrozenPanes]:
    "틀 고정을 지원하지 않아, 스크롤하면 고정한 행과 열도 함께 움직입니다.",
  [documentWarnings.xlsxCanvasClamped]:
    "캔버스 크기 제한에 맞추기 위해 XLSX 렌더링 해상도를 낮췄습니다.",
  [documentWarnings.xlsxPrintAreaOmitted]:
    "일부 XLSX 인쇄 영역을 모두 표시하거나 인쇄할 수 없습니다.",
  [documentWarnings.xlsxHeaderFooter]: "XLSX 인쇄 머리글과 바닥글의 그림은 인쇄되지 않습니다.",
  [documentWarnings.xlsxPrintArea]: "유효하지 않은 XLSX 인쇄 영역을 건너뛰었습니다.",
  [documentWarnings.omittedPageLinks]:
    "대상 쪽을 선택하지 않아 추출한 사본에서 일부 링크를 제외했습니다.",
  [documentWarnings.fontIntegrity]:
    "일부 사용자 지정 글꼴을 검증하지 못해 건너뛰었습니다. 대체 글꼴이 사용되거나 일부 글자가 표시되지 않을 수 있습니다.",
  [documentWarnings.fontIntegrityFallback]:
    "일부 사용자 지정 글꼴을 검증하지 못해 검증된 대체 글꼴을 선택했습니다.",
  [documentWarnings.pdfMissingFont]:
    "PDF 글꼴 “{font}”의 대체 글꼴을 찾지 못해 일부 글자가 표시되지 않을 수 있습니다.",
  [documentWarnings.ifcEntity]: "IFC 항목을 끝까지 읽지 못해 모델 일부가 누락될 수 있습니다.",
  [documentWarnings.dicomMetadata]: "DICOM 메타데이터 일부를 읽지 못했습니다.",
  [documentWarnings.dicomFrameCount]: "실제 DICOM 프레임 수가 파일에 기록된 수와 다릅니다.",
  [documentWarnings.emailDepth]: "이메일의 중첩 단계가 한도를 넘어 일부 내용을 건너뛰었습니다.",
  [documentWarnings.emailIncomplete]:
    "이메일의 구분선이 누락되어 일부 내용이나 첨부 파일이 빠졌을 수 있습니다.",
  [documentWarnings.tiffTiles]: "일부 TIFF 타일이 누락되었거나 불완전합니다.",
  [documentWarnings.tiffPages]: "TIFF 페이지 목록이 불완전해 일부 페이지가 누락될 수 있습니다.",
  [documentWarnings.tiffJpeg]: "일부 TIFF 페이지가 지원하지 않는 JPEG 압축을 사용합니다.",
  [documentWarnings.tiffCompression]: "일부 TIFF 페이지가 지원하지 않는 압축 방식을 사용합니다.",
  [documentWarnings.gltfGeometry]: "glTF 메시 데이터가 불완전해 일부 형상을 건너뛰었습니다.",
  [documentWarnings.gltfImages]: "glTF 모델이 참조하는 외부 이미지를 불러올 수 없습니다.",
};
