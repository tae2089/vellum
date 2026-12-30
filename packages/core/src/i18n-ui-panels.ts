/** Consolidated UI copy for permission badge, form layer, media viewer, and minor UI surfaces (#4076). */
export interface PanelsUiMessages {
  permOwnerBadge?: string;
  permOwnerTitle?: string;
  permOwnerDesc?: string;
  permUserBadge?: string;
  permUserTitle?: string;
  permUserDesc?: string;
  permUnknownBadge?: string;
  permUnknownTitle?: string;
  permUnknownDesc?: string;
  permPrintLabel?: string;
  permCopyLabel?: string;
  permModifyLabel?: string;
  permAnnotateLabel?: string;
  permAllowed?: string;
  permRestricted?: string;
  permKeptRestricted?: string;
  permAdvisoryNote?: string;
  permRespectOffNote?: string;
  formTextField?: string;
  formCheckboxField?: string;
  formRadioField?: string;
  formSelectField?: string;
  formSelectPlaceholder?: string;
  formMaskedText?: string;
  formMaskedSelect?: string;
  formMaskedCheckGlyph?: string;
  formMaskedStatus?: string;
  formSignatureLabelEmpty?: string;
  formSignatureLabelSigned?: string;
  formSignatureLabelMasked?: string;
  formSignatureUnsupportedNote?: string;
  formSignatureAriaEmpty?: string;
  formSignatureAriaSigned?: string;
  formSignatureAriaMasked?: string;
  formMaskNotice?: string;
  formUnmaskAction?: string;
  mediaUnknownDuration?: string;
  mediaErrorAborted?: string;
  mediaErrorNetwork?: string;
  mediaErrorDecode?: string;
  mediaErrorUnsupported?: string;
  mediaErrorUnknown?: string;
  mediaNoteSeekHint?: string;
  mediaNoWaveformData?: string;
  /** `{formats}` is joined supported format labels (e.g. "PDF / DOCX"). */
  emptyDropFormatsHint?: string;
  diffNoDiffLoaded?: string;
  diffNoTextDifferences?: string;
  diffBeforeLabel?: string;
  diffAfterLabel?: string;
  /** `{page}` is 1-based destination page number. */
  linkGoToPage?: string;
  sigUnsupportedFormat?: string;
  sigReadFailed?: string;
  sigDecodeFailed?: string;
  sigImageAlt?: string;
  sandboxFrameTitle?: string;
  /** `{w}` and `{h}` are pixel dimensions. */
  contentEditImageTitle?: string;
  formBuilderOptionLabel?: string;
}

export const panelsKoUi: Required<PanelsUiMessages> = {
  permOwnerBadge: "권한: 소유자",
  permOwnerTitle: "소유자 권한 (확인됨)",
  permOwnerDesc: "소유자 비밀번호가 확인되어 문서의 인쇄·복사·수정·주석 제한이 해제되었습니다.",
  permUserBadge: "권한: 일반 사용자",
  permUserTitle: "일반 사용자 권한",
  permUserDesc: "일반 사용자 세션으로 문서에 기록된 제한을 적용합니다.",
  permUnknownBadge: "권한: 확인 불가",
  permUnknownTitle: "소유자 비밀번호 확인 불가",
  permUnknownDesc: "소유자 비밀번호 상태를 확인할 수 없어 문서에 기록된 제한을 그대로 유지합니다.",
  permPrintLabel: "인쇄",
  permCopyLabel: "복사",
  permModifyLabel: "수정",
  permAnnotateLabel: "주석",
  permAllowed: "허용",
  permRestricted: "제한",
  permKeptRestricted: "제한 유지",
  permAdvisoryNote: "권한 표시는 권고용 UI 힌트이며 DRM 강제 수단이 아닙니다.",
  permRespectOffNote: "현재 뷰어에서 respectPermissions가 꺼져 있어 동작이 차단되지 않습니다.",
  formTextField: "텍스트 입력란",
  formCheckboxField: "체크박스",
  formRadioField: "라디오 버튼",
  formSelectField: "선택 목록",
  formSelectPlaceholder: "— 선택 —",
  formMaskedText: "••••••",
  formMaskedSelect: "가려짐",
  formMaskedCheckGlyph: "—",
  formMaskedStatus: "값 가림",
  formSignatureLabelEmpty: "서명란 · 미서명",
  formSignatureLabelSigned: "서명란 · 서명됨",
  formSignatureLabelMasked: "서명란 · 가려짐",
  formSignatureUnsupportedNote: "직접 서명 입력 미지원",
  formSignatureAriaEmpty: "미서명 서명란입니다. 직접 서명 입력은 지원하지 않습니다.",
  formSignatureAriaSigned: "서명된 서명란입니다. 직접 서명 입력은 지원하지 않습니다.",
  formSignatureAriaMasked: "서명란 값이 가려져 있으며 편집이 중지되었습니다.",
  formMaskNotice:
    "보기 화면에서 양식 입력값이 가려지고 편집이 일시 중지됩니다. 인쇄·내보내기·본문 글자 및 미지원 필드에는 적용되지 않습니다.",
  formUnmaskAction: "값 표시",
  mediaUnknownDuration: "--:--.-",
  mediaErrorAborted: "미디어 불러오기가 중단되었습니다. 원본 파일을 확인한 뒤 다시 시도하세요.",
  mediaErrorNetwork: "미디어 파일을 불러오는 중 네트워크 오류가 발생했습니다.",
  mediaErrorDecode:
    "미디어 파일을 디코딩할 수 없습니다. 프레임 캡처와 시점 메모 등록이 제한됩니다.",
  mediaErrorUnsupported:
    "지원하지 않거나 손상된 미디어 형식입니다. 프레임 캡처와 시점 메모 등록이 제한됩니다.",
  mediaErrorUnknown: "미디어 파일을 열 수 없습니다. 프레임 캡처와 시점 메모 등록이 제한됩니다.",
  mediaNoteSeekHint: "해당 시점으로 이동",
  mediaNoWaveformData: "파형 데이터 없음",
  emptyDropFormatsHint: "{formats} 파일을 여기에 놓거나 파일 열기를 클릭하세요.",
  diffNoDiffLoaded: "불러온 비교 결과 없음",
  diffNoTextDifferences: "표시할 텍스트 차이가 없습니다.",
  diffBeforeLabel: "원본",
  diffAfterLabel: "수정본",
  linkGoToPage: "{page}쪽으로 이동",
  sigUnsupportedFormat:
    "지원하지 않는 이미지 형식입니다. PNG, JPEG 또는 WebP 이미지를 업로드하세요.",
  sigReadFailed: "선택한 이미지 파일을 읽지 못했습니다.",
  sigDecodeFailed: "선택한 이미지 파일을 디코딩하지 못했습니다.",
  sigImageAlt: "서명",
  sandboxFrameTitle: "Vellum 샌드박스 문서 뷰어",
  contentEditImageTitle: "이미지 {w}x{h}",
  formBuilderOptionLabel: "선택지",
};

export const panelsEnUi: Required<PanelsUiMessages> = {
  permOwnerBadge: "Access: Owner",
  permOwnerTitle: "Owner Access (Verified)",
  permOwnerDesc:
    "Owner password was verified; document print, copy, modify, and annotate limits are lifted.",
  permUserBadge: "Access: User",
  permUserTitle: "User Access",
  permUserDesc: "Opened as a regular user; document restrictions are applied.",
  permUnknownBadge: "Access: Unknown",
  permUnknownTitle: "Owner Password Unverified",
  permUnknownDesc: "Owner password status could not be verified; document restrictions are kept.",
  permPrintLabel: "Print",
  permCopyLabel: "Copy",
  permModifyLabel: "Modify",
  permAnnotateLabel: "Annotate",
  permAllowed: "Allowed",
  permRestricted: "Restricted",
  permKeptRestricted: "Kept restricted",
  permAdvisoryNote: "Permission flags are advisory UI hints, not DRM enforcement.",
  permRespectOffNote: "respectPermissions is off, so viewer actions are currently not blocked.",
  formTextField: "Text field",
  formCheckboxField: "Checkbox field",
  formRadioField: "Radio field",
  formSelectField: "Select field",
  formSelectPlaceholder: "— Select —",
  formMaskedText: "••••••",
  formMaskedSelect: "Masked",
  formMaskedCheckGlyph: "—",
  formMaskedStatus: "value masked",
  formSignatureLabelEmpty: "Signature · Unsigned",
  formSignatureLabelSigned: "Signature · Signed",
  formSignatureLabelMasked: "Signature · Masked",
  formSignatureUnsupportedNote: "Inline entry unsupported",
  formSignatureAriaEmpty: "Unsigned signature field. Inline signature entry is not supported.",
  formSignatureAriaSigned: "Signed signature field. Inline signature entry is not supported.",
  formSignatureAriaMasked: "Signature field value is masked. Editing is paused.",
  formMaskNotice:
    "Form values are masked in this view. Editing is paused. Does not apply to print, export, PDF body text, or unsupported field types.",
  formUnmaskAction: "Show values",
  mediaUnknownDuration: "--:--.-",
  mediaErrorAborted: "Media loading was aborted. Check the source and try again.",
  mediaErrorNetwork: "Network error occurred while loading this media file.",
  mediaErrorDecode:
    "Unable to decode this media file. Frame capture and timecode notes are disabled.",
  mediaErrorUnsupported:
    "This media format is unsupported or corrupted. Frame capture and timecode notes are disabled.",
  mediaErrorUnknown:
    "Failed to load this media file. Frame capture and timecode notes are disabled.",
  mediaNoteSeekHint: "Seek to timecode",
  mediaNoWaveformData: "No waveform data",
  emptyDropFormatsHint: "Drop a {formats} file here, or click Open File.",
  diffNoDiffLoaded: "No diff loaded",
  diffNoTextDifferences: "No text differences to display.",
  diffBeforeLabel: "Original",
  diffAfterLabel: "Revised",
  linkGoToPage: "Go to page {page}",
  sigUnsupportedFormat: "Unsupported image format. Upload a PNG, JPEG, or WebP image.",
  sigReadFailed: "Failed to read the selected image file.",
  sigDecodeFailed: "Unable to decode the selected image file.",
  sigImageAlt: "Signature",
  sandboxFrameTitle: "Vellum Sandboxed Document Viewer",
  contentEditImageTitle: "Image {w}x{h}",
  formBuilderOptionLabel: "Option",
};
