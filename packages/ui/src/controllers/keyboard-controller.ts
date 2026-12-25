export type ViewerShortcutAction = "open-search" | "undo" | "redo" | "delete-selected" | "escape";

export interface KeyboardEventTargetLike {
  tagName?: string;
  isContentEditable?: boolean;
}

export interface KeyboardEventLike {
  key: string;
  keyCode?: number;
  isComposing?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  target?: EventTarget | KeyboardEventTargetLike | null;
  composedPath?: () => EventTarget[];
}

const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

export function isEditableTarget(event: KeyboardEventLike): boolean {
  const pathTarget = event.composedPath?.()[0] ?? event.target;
  if (!pathTarget || typeof pathTarget !== "object") return false;
  const candidate = pathTarget as KeyboardEventTargetLike;
  if (candidate.isContentEditable === true) return true;
  if (typeof candidate.tagName === "string") {
    return EDITABLE_TAGS.has(candidate.tagName.toUpperCase());
  }
  return false;
}

function resolveModShortcut(key: string, shiftKey: boolean): ViewerShortcutAction | null {
  if (key === "f" && !shiftKey) return "open-search";
  if (key === "z") return shiftKey ? "redo" : "undo";
  if (key === "y" && !shiftKey) return "redo";
  return null;
}

export function resolveViewerShortcut(event: KeyboardEventLike): ViewerShortcutAction | null {
  if (event.isComposing || event.keyCode === 229) return null;
  if (event.key === "Escape") return "escape";
  if (isEditableTarget(event) || event.altKey) return null;

  if (event.ctrlKey || event.metaKey) {
    return resolveModShortcut(event.key.toLowerCase(), Boolean(event.shiftKey));
  }

  if (event.key === "Delete" || event.key === "Backspace") {
    return "delete-selected";
  }

  return null;
}

export interface ViewerShortcutHandlers {
  hasDocument: boolean;
  canUndo: boolean;
  canRedo: boolean;
  hasSelectedAnnotation: boolean;
  signatureModalOpen: boolean;
  searchOpen: boolean;
  readOnly?: boolean;
  hasActiveToolOrSelection: boolean;
  onOpenSearch: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onDeleteSelected: () => void;
  onCloseSignatureModal: () => void;
  onCloseSearch: () => void;
  onResetSelection: () => void;
}

function dispatchEscape(
  event: { preventDefault?: () => void },
  handlers: ViewerShortcutHandlers,
): void {
  if (handlers.signatureModalOpen) {
    event.preventDefault?.();
    handlers.onCloseSignatureModal();
  } else if (handlers.searchOpen) {
    event.preventDefault?.();
    handlers.onCloseSearch();
  } else if (handlers.hasActiveToolOrSelection) {
    event.preventDefault?.();
    handlers.onResetSelection();
  }
}

let lastActiveViewerHost: HTMLElement | null = null;

export function setActiveViewerHost(host: HTMLElement): void {
  lastActiveViewerHost = host;
}

export function clearActiveViewerHost(host: HTMLElement): void {
  if (lastActiveViewerHost === host) {
    lastActiveViewerHost = null;
  }
}

export function isActiveViewerForShortcut(host: HTMLElement, event: KeyboardEventLike): boolean {
  const path = event.composedPath?.() ?? [];
  if (path.includes(host)) return true;
  for (const node of path) {
    if (
      node &&
      typeof node === "object" &&
      "tagName" in node &&
      (node as { tagName?: string }).tagName === "VELLUM-VIEWER" &&
      node !== host
    ) {
      return false;
    }
  }
  if (typeof document !== "undefined" && document.activeElement instanceof Element) {
    const focusedViewer = document.activeElement.closest("vellum-viewer");
    if (focusedViewer) return focusedViewer === host;
  }
  if (lastActiveViewerHost?.isConnected) {
    return lastActiveViewerHost === host;
  }
  return true;
}

export function dispatchViewerShortcut(
  event: KeyboardEventLike & { preventDefault?: () => void },
  handlers: ViewerShortcutHandlers,
): ViewerShortcutAction | null {
  const action = resolveViewerShortcut(event);
  if (!action) return null;

  if (action === "escape") {
    dispatchEscape(event, handlers);
    return action;
  }

  if (!handlers.hasDocument) return action;

  if (action === "open-search") {
    event.preventDefault?.();
    handlers.onOpenSearch();
  } else if (action === "undo" && handlers.canUndo && !handlers.readOnly) {
    event.preventDefault?.();
    handlers.onUndo();
  } else if (action === "redo" && handlers.canRedo && !handlers.readOnly) {
    event.preventDefault?.();
    handlers.onRedo();
  } else if (action === "delete-selected" && handlers.hasSelectedAnnotation && !handlers.readOnly) {
    event.preventDefault?.();
    handlers.onDeleteSelected();
  }
  return action;
}
