import type {
  DocumentInfo,
  HwpCharFormat,
  HwpDocumentEditSnapshot,
  HwpEditOperation,
  HwpParaFormat,
  VellumUiMessages,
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
  tableIndex: number;
  rowIndex: number;
  colIndex: number;
  pictureIndex: number;
  imageFileName: string;
  imageBytes: Uint8Array | null;
  imageMimeType: string;
  imageWidth: number;
  imageHeight: number;
  imageAlt: string;
  memoAuthor: string;
  memoText: string;
  memoDrafts: Record<number, string>;
  snapshot: HwpDocumentEditSnapshot | null;
  inspected: boolean;
  exportFormat: "hwp" | "hwpx" | "hml" | "pdf";
  banners: HwpFeedbackBanner[];
}

const HWP_MIME_TYPES = new Set([
  "application/x-hwp",
  "application/haansofthwpx",
  "application/haansofthml",
]);

const STATES = new WeakMap<object, HwpEditState>();
const EDIT_QUEUES = new WeakMap<HwpEditState, Promise<unknown>>();

export function formatHwpEditError(err: unknown, messages?: VellumUiMessages): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const fallback = messages?.hwpEditFailed ?? "Could not apply edit.";
  const overlap = messages?.hwpMemoOverlapError ?? "A memo already exists on this paragraph.";
  if (raw.includes("[memo_overlap]")) return overlap;
  if (raw.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as { code?: unknown; message?: unknown; error?: unknown };
      if (parsed.code === "memo_overlap") return overlap;
      if (typeof parsed.message === "string" && parsed.message) return parsed.message;
      if (typeof parsed.error === "string" && parsed.error) return parsed.error;
      return fallback;
    } catch {
      return fallback;
    }
  }
  return raw || fallback;
}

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
    tableIndex: 0,
    rowIndex: 0,
    colIndex: 0,
    pictureIndex: 0,
    imageFileName: "",
    imageBytes: null,
    imageMimeType: "",
    imageWidth: 320,
    imageHeight: 200,
    imageAlt: "",
    memoAuthor: "",
    memoText: "",
    memoDrafts: {},
    snapshot: null,
    inspected: false,
    exportFormat: "hwp",
    banners: [],
  };
}

export function syncHwpSnapshot(
  state: HwpEditState,
  snapshot: HwpDocumentEditSnapshot | undefined,
): void {
  if (!snapshot) return;
  state.snapshot = snapshot;
  state.paraIndex = Math.max(0, Math.min(snapshot.paragraphCount - 1, state.paraIndex));
  if (snapshot.tables.length > 0) {
    state.tableIndex = Math.max(0, Math.min(snapshot.tables.length - 1, state.tableIndex));
  } else {
    state.tableIndex = 0;
  }
  if (snapshot.pictures.length > 0) {
    state.pictureIndex = Math.max(0, Math.min(snapshot.pictures.length - 1, state.pictureIndex));
  } else {
    state.pictureIndex = 0;
  }
}

export function inspectHwpDocument(
  viewer: VellumViewerElement | undefined,
  state: HwpEditState,
): Promise<boolean> {
  if (!viewer || state.inspected) return Promise.resolve(false);
  state.inspected = true;
  return runHwpEditCommand(viewer, state, {
    op: "inspectDocument",
    sectionIndex: state.sectionIndex,
  });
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
  if (state.dirty || state.snapshot?.paragraphTexts) return;
  if (!state.committedText && pageText) {
    state.committedText = pageText;
    state.draftText = pageText;
  }
}

export function syncHwpDraftFromSnapshot(state: HwpEditState, force = false): void {
  const text = state.snapshot?.paragraphTexts?.[state.paraIndex];
  if (text === undefined || (!force && state.dirty)) return;
  state.committedText = text;
  state.draftText = text;
  state.dirty = false;
}

export function runHwpEditCommand(
  viewer: VellumViewerElement | undefined,
  state: HwpEditState,
  command: HwpEditOperation,
  onAfter?: () => void,
  messages?: VellumUiMessages,
): Promise<boolean> {
  if (!viewer || viewer.readOnly) return Promise.resolve(false);
  const prev = EDIT_QUEUES.get(state) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      if (viewer.readOnly) return false;
      try {
        const res = await viewer.getEngine().applyHwpEdit(command);
        syncHwpSnapshot(state, res.snapshot);
        onAfter?.();
        const forceTextSync =
          command.op === "undo" ||
          command.op === "redo" ||
          command.op === "insertParagraph" ||
          command.op === "deleteParagraph" ||
          command.op === "replaceParagraphText";
        syncHwpDraftFromSnapshot(state, forceTextSync);
        if (command.op === "inspectDocument") {
          viewer.requestUpdate();
        } else {
          viewer.refreshAfterDocumentChange();
        }
        return true;
      } catch (err) {
        dispatchOperationError(viewer, err);
        state.banners = [{ kind: "error", message: formatHwpEditError(err, messages) }];
        viewer.requestUpdate();
        return false;
      }
    });
  EDIT_QUEUES.set(state, next);
  return next;
}

export function applyHwpCharFormatChange(
  viewer: VellumViewerElement | undefined,
  state: HwpEditState,
  patch: Partial<HwpCharFormat>,
  messages?: VellumUiMessages,
): Promise<boolean> {
  Object.assign(state, patch);
  viewer?.requestUpdate();
  const length = Math.max(1, state.draftText.length || state.committedText.length);
  return runHwpEditCommand(
    viewer,
    state,
    {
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
    },
    undefined,
    messages,
  );
}

export function applyHwpParaFormatChange(
  viewer: VellumViewerElement | undefined,
  state: HwpEditState,
  patch: Partial<HwpParaFormat>,
  messages?: VellumUiMessages,
): Promise<boolean> {
  Object.assign(state, patch);
  viewer?.requestUpdate();
  return runHwpEditCommand(
    viewer,
    state,
    {
      op: "applyParaFormat",
      sectionIndex: state.sectionIndex,
      paraIndex: state.paraIndex,
      format: { align: state.align, lineSpacing: state.lineSpacing },
    },
    undefined,
    messages,
  );
}
