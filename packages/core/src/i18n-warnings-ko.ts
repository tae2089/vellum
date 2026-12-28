import { documentWarnings } from "./document-warnings.js";
export const koreanWarnings = {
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
  [documentWarnings.xlsxSheetBackground]: "시트 배경 그림을 표시하지 못했습니다.",
  [documentWarnings.xlsxInCellImage]: "셀에 배치한 그림 일부를 지원하지 않아 표시하지 않습니다.",
  [documentWarnings.xlsxFrozenPanes]:
    "틀 고정을 지원하지 않아, 스크롤하면 고정한 행과 열도 함께 움직입니다.",
  [documentWarnings.xlsxCanvasClamped]:
    "캔버스 크기 제한에 맞추기 위해 XLSX 렌더링 해상도를 낮췄습니다.",
  [documentWarnings.xlsxHeaderFooter]:
    "XLSX 인쇄 머리글과 바닥글은 지원되지 않아 인쇄에서 빠집니다.",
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
