/** Words for placing annotations with the keyboard. */
export interface AnnotationKeyUiMessages {
  annotationKeysLabel?: string;
  annotationKeysPlace?: string;
  annotationKeysStart?: string;
  annotationKeysFinish?: string;
  annotationCursorAt?: string;
  annotationCursorEdge?: string;
  annotationCursorStarted?: string;
  annotationCursorTooSmall?: string;
  annotationCursorCancelled?: string;
  annotationCursorAdded?: string;
}

export const annotationKeysEnUi: AnnotationKeyUiMessages = {
  annotationKeysLabel:
    "{tool}, page {page}. Arrow keys move the cursor, Shift moves it further, Enter places, Escape cancels.",
  annotationKeysPlace: "Enter: place · Esc: cancel",
  annotationKeysStart: "Enter: start · Esc: cancel",
  annotationKeysFinish: "Arrows: size · Enter: finish · Esc: cancel",
  annotationCursorAt: "{x}% across, {y}% down",
  annotationCursorEdge: "Page edge",
  annotationCursorStarted: "Started. Move with the arrow keys, then press Enter to finish.",
  annotationCursorTooSmall: "Too small. Move further with the arrow keys.",
  annotationCursorCancelled: "Cancelled",
  annotationCursorAdded: "Annotation added",
};

export const annotationKeysKoUi: AnnotationKeyUiMessages = {
  annotationKeysLabel:
    "{tool}, {page}페이지. 화살표 키로 커서를 옮기고, Shift를 함께 누르면 더 멀리 옮깁니다. Enter로 놓고 Esc로 취소합니다.",
  annotationKeysPlace: "Enter: 놓기 · Esc: 취소",
  annotationKeysStart: "Enter: 시작 · Esc: 취소",
  annotationKeysFinish: "화살표: 크기 · Enter: 완료 · Esc: 취소",
  annotationCursorAt: "가로 {x}%, 세로 {y}%",
  annotationCursorEdge: "페이지 경계",
  annotationCursorStarted: "시작했습니다. 화살표 키로 옮긴 뒤 Enter를 눌러 완료하세요.",
  annotationCursorTooSmall: "너무 작습니다. 화살표 키로 더 옮기세요.",
  annotationCursorCancelled: "취소했습니다",
  annotationCursorAdded: "주석을 추가했습니다",
};
