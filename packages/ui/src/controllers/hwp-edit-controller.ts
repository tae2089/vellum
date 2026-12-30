import type {
  DocumentInfo,
  HwpCharFormat,
  HwpEditOperation,
  HwpParaFormat,
} from "@vellum-sdk/core";
import type { VellumViewerElement } from "../vellum-viewer.js";
import { dispatchOperationError } from "./load-failure.js";

export type HwpEditTool = "text" | "format" | "paragraph" | "table" | "image" | "memo" | "export";

export interface HwpFeedbackBanner {
  kind: "success" | "warning" | "error";
  message: string;
}

export interface HwpEditState {
  docRef: DocumentInfo | null;
  docTitle: string | null;
  editing: boolean;
  tool: HwpEditTool;
  sectionIndex: number;
  paraIndex: number;
  draftText: string;
  committedText: string;
  dirty: boolean;
  fontSizePt: number;
  color: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  align: NonNullable<HwpParaFormat["align"]>;
  lineSpacing: number;
  tableRows: number;
  tableCols: number;
  imageFileName: string;
  imageBytes: Uint8Array | null;
  imageMimeType: string;
  imageWidth: number;
  imageHeight: number;
  imageAlt: string;
  memoAuthor: string;
  memoText: string;
  exportFormat: "hwp" | "hwpx" | "hml" | "pdf";
  banners: HwpFeedbackBanner[];
}

const HWP_MIME_TYPES = new Set([
  "application/x-hwp",
  "application/haansofthwpx",
  "application/haansofthml",
]);

const STATES = new WeakMap<object, HwpEditState>();

export function isHwpMimeType(mimeType?: string): boolean {
  return typeof mimeType === "string" && HWP_MIME_TYPES.has(mimeType.toLowerCase());
}

export function createInitialHwpEditState(doc: DocumentInfo | null): HwpEditState {
  return {
    docRef: doc,
    docTitle: doc?.title ?? null,
    editing: false,
    tool: "text",
    sectionIndex: 0,
    paraIndex: 0,
    draftText: "",
    committedText: "",
    dirty: false,
    fontSizePt: 11,
    color: "#16211d",
    bold: false,
    italic: false,
    underline: false,
    align: "left",
    lineSpacing: 160,
    tableRows: 3,
    tableCols: 3,
    imageFileName: "",
    imageBytes: null,
    imageMimeType: "",
    imageWidth: 320,
    imageHeight: 200,
    imageAlt: "",
    memoAuthor: "",
    memoText: "",
    exportFormat: "hwp",
    banners: [],
  };
}

export function getHwpEditState(ownerKey: object, doc: DocumentInfo | null): HwpEditState {
  const existing = STATES.get(ownerKey);
  // Reset only when a different document is opened or closed (not on page-edit DocumentInfo updates).
  const sameDoc =
    existing &&
    (existing.docRef === doc ||
      (doc !== null &&
        existing.docRef !== null &&
        existing.docRef.mimeType === doc.mimeType &&
        existing.docTitle === doc.title));
  if (sameDoc && existing) {
    existing.docRef = doc;
    return existing;
  }
  const fresh = createInitialHwpEditState(doc);
  STATES.set(ownerKey, fresh);
  return fresh;
}

export function resolveViewerFromNode(node: EventTarget | null): VellumViewerElement | undefined {
  if (!(node instanceof Node)) return undefined;
  const root = node.getRootNode() as Partial<ShadowRoot>;
  const host = root.host as VellumViewerElement | undefined;
  return host?.localName === "vellum-viewer" ? host : undefined;
}

export function syncHwpDraftFromPageText(state: HwpEditState, pageText: string): void {
  if (state.dirty) return;
  if (!state.committedText && pageText) {
    state.committedText = pageText;
    state.draftText = pageText;
  }
}

export async function runHwpEditCommand(
  viewer: VellumViewerElement | undefined,
  state: HwpEditState,
  command: HwpEditOperation,
  onAfter?: () => void,
): Promise<boolean> {
  if (!viewer || viewer.readOnly) return false;
  try {
    await viewer.getEngine().applyHwpEdit(command);
    onAfter?.();
    viewer.refreshAfterDocumentChange();
    return true;
  } catch (err) {
    dispatchOperationError(viewer, err);
    state.banners = [
      { kind: "error", message: err instanceof Error ? err.message : "HWP edit failed." },
    ];
    viewer.requestUpdate();
    return false;
  }
}

export function applyHwpCharFormatChange(
  viewer: VellumViewerElement | undefined,
  state: HwpEditState,
  patch: Partial<HwpCharFormat>,
): Promise<boolean> {
  Object.assign(state, patch);
  const length = Math.max(1, state.draftText.length || state.committedText.length);
  return runHwpEditCommand(viewer, state, {
    op: "applyCharFormat",
    sectionIndex: state.sectionIndex,
    paraIndex: state.paraIndex,
    start: 0,
    end: length,
    format: {
      bold: state.bold,
      italic: state.italic,
      underline: state.underline,
      fontSizePt: state.fontSizePt,
      color: state.color,
    },
  });
}

export function applyHwpParaFormatChange(
  viewer: VellumViewerElement | undefined,
  state: HwpEditState,
  patch: Partial<HwpParaFormat>,
): Promise<boolean> {
  Object.assign(state, patch);
  return runHwpEditCommand(viewer, state, {
    op: "applyParaFormat",
    sectionIndex: state.sectionIndex,
    paraIndex: state.paraIndex,
    format: { align: state.align, lineSpacing: state.lineSpacing },
  });
}
