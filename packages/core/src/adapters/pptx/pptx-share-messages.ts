export type PptxShareLocale = "ko" | "en";
export type PptxNotesVerificationStatus = "verified" | "partial" | "unverified";

export interface PptxHiddenSlidesNotice {
  /** Number of hidden slides in the shared source archive, or `null` when unverified. */
  count: number | null;
  messages: {
    ko: string;
    en: string;
  };
}

export interface PptxSpeakerNotesSummary {
  status: PptxNotesVerificationStatus;
  /** Total slides in the shared source file (visible + hidden), or `null` when archive unreadable. */
  totalSlideCount: number | null;
  visibleSlideCount: number | null;
  /** Separate from speaker-notes counts; hidden slides are still counted in `slidesWithNotesCount`. */
  hiddenSlideCount: number | null;
  /** Exact count when `status === "verified"`, otherwise `null` (never disguised as `0`). */
  slidesWithNotesCount: number | null;
  /** Confirmed slides with real notes even when status is `"partial"`. */
  verifiedSlidesWithNotesCount: number;
  visibleSlidesWithNotesCount: number | null;
  hiddenSlidesWithNotesCount: number | null;
  unverifiedSlideCount: number;
  /** Count of unlinked `ppt/notesSlides/notesSlide*.xml` parts containing substantive text. */
  unlinkedNotesWithTextCount: number;
  /** `true` if any substantive note was verified, `false` if verified zero, `null` otherwise. */
  hasSpeakerNotes: boolean | null;
  hiddenSlidesNotice: PptxHiddenSlidesNotice;
  messages: {
    ko: string;
    en: string;
  };
}

export interface PptxNotesMessageInput {
  status: PptxNotesVerificationStatus;
  slidesWithNotesCount: number | null;
  verifiedSlidesWithNotesCount: number;
  hiddenSlidesWithNotesCount: number | null;
  unverifiedSlideCount: number;
  unlinkedNotesWithTextCount: number;
}

export const DEFAULT_PLACEHOLDER_PATTERNS = new Set([
  "click to add notes",
  "click to add speaker notes",
  "add speaker notes",
  "add notes",
  "type speaker notes",
  "enter speaker notes",
  "enter notes",
  "notes",
  "speaker notes",
  "노트를 추가하려면 클릭하십시오",
  "노트를 추가하려면 클릭하세요",
  "발표자 노트를 추가하려면 클릭하십시오",
  "발표자 노트를 추가하려면 클릭하세요",
  "메모를 추가하려면 클릭하십시오",
  "메모를 추가하려면 클릭하세요",
  "슬라이드 노트를 추가하려면 클릭하십시오",
  "슬라이드 노트를 추가하려면 클릭하세요",
  "노트 추가",
  "발표자 노트 추가",
  "여기에 노트를 입력하세요",
  "여기에 메모를 입력하세요",
  "‹#›",
  "#",
  "*",
]);

export function buildHiddenSlidesNotice(count: number | null): PptxHiddenSlidesNotice {
  if (count === null) {
    return {
      count: null,
      messages: {
        ko: "숨김 슬라이드: 확인 불가",
        en: "Hidden slides: unverified",
      },
    };
  }
  return {
    count,
    messages: {
      ko:
        count > 0
          ? `숨김 슬라이드: ${count}장(발표 화면에서 제외되지만 원본 파일에 포함됨)`
          : "숨김 슬라이드: 없음(0장)",
      en:
        count > 0
          ? `Hidden slides: ${count} (excluded from slideshow, included in source file)`
          : "Hidden slides: none (0)",
    },
  };
}

export function formatSpeakerNotesKo(s: PptxNotesMessageInput): string {
  if (s.status === "unverified") {
    return "발표자 노트: 확인 불가(노트 없음으로 간주하지 마세요). 원문·슬라이드 제목 미포함.";
  }
  if (s.status === "partial") {
    return `발표자 노트: 일부 확인 불가(확인 불가 ${s.unverifiedSlideCount}장, 확인된 노트 ${s.verifiedSlidesWithNotesCount}장). 원문·슬라이드 제목 미포함.`;
  }
  const hiddenPart =
    (s.hiddenSlidesWithNotesCount ?? 0) > 0
      ? `(숨김 슬라이드 ${s.hiddenSlidesWithNotesCount}장 포함)`
      : "";
  const unlinkedPart =
    s.unlinkedNotesWithTextCount > 0 ? ` / 미연결 노트 파트 ${s.unlinkedNotesWithTextCount}개` : "";
  return s.slidesWithNotesCount === 0
    ? `발표자 노트: 없음(0장)${unlinkedPart}. 원문·슬라이드 제목 미포함.`
    : `발표자 노트: ${s.slidesWithNotesCount}장 포함${hiddenPart}${unlinkedPart}. 원문·슬라이드 제목 미포함.`;
}

export function formatSpeakerNotesEn(s: PptxNotesMessageInput): string {
  if (s.status === "unverified") {
    return "Speaker notes: unverified (do not treat as zero notes). Note text and slide titles omitted.";
  }
  if (s.status === "partial") {
    return `Speaker notes: partially unverified (${s.unverifiedSlideCount} slide(s) unverified, ${s.verifiedSlidesWithNotesCount} confirmed with notes). Note text and slide titles omitted.`;
  }
  const hiddenPart =
    (s.hiddenSlidesWithNotesCount ?? 0) > 0
      ? ` (including ${s.hiddenSlidesWithNotesCount} hidden slide(s))`
      : "";
  const unlinkedPart =
    s.unlinkedNotesWithTextCount > 0
      ? ` / ${s.unlinkedNotesWithTextCount} unlinked note part(s)`
      : "";
  return s.slidesWithNotesCount === 0
    ? `Speaker notes: none (0 slide(s))${unlinkedPart}. Note text and slide titles omitted.`
    : `Speaker notes: ${s.slidesWithNotesCount} slide(s) contain notes${hiddenPart}${unlinkedPart}. Note text and slide titles omitted.`;
}

export function buildUnverifiedPptxSummary(): PptxSpeakerNotesSummary {
  const input: PptxNotesMessageInput = {
    status: "unverified",
    slidesWithNotesCount: null,
    verifiedSlidesWithNotesCount: 0,
    hiddenSlidesWithNotesCount: null,
    unverifiedSlideCount: 0,
    unlinkedNotesWithTextCount: 0,
  };
  return {
    status: "unverified",
    totalSlideCount: null,
    visibleSlideCount: null,
    hiddenSlideCount: null,
    slidesWithNotesCount: null,
    verifiedSlidesWithNotesCount: 0,
    visibleSlidesWithNotesCount: null,
    hiddenSlidesWithNotesCount: null,
    unverifiedSlideCount: 0,
    unlinkedNotesWithTextCount: 0,
    hasSpeakerNotes: null,
    hiddenSlidesNotice: buildHiddenSlidesNotice(null),
    messages: {
      ko: formatSpeakerNotesKo(input),
      en: formatSpeakerNotesEn(input),
    },
  };
}
