import { describe, expect, it, vi } from "vitest";
import {
  dispatchViewerShortcut,
  isEditableTarget,
  resolveViewerShortcut,
  type ViewerShortcutHandlers,
} from "../src/controllers/keyboard-controller.js";

function createHandlers(overrides: Partial<ViewerShortcutHandlers> = {}): ViewerShortcutHandlers {
  return {
    hasDocument: true,
    canUndo: true,
    canRedo: true,
    hasSelectedAnnotation: true,
    signatureModalOpen: false,
    searchOpen: false,
    hasActiveToolOrSelection: false,
    onOpenSearch: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onDeleteSelected: vi.fn(),
    onCloseSignatureModal: vi.fn(),
    onCloseSearch: vi.fn(),
    onResetSelection: vi.fn(),
    ...overrides,
  };
}

describe("keyboard-controller", () => {
  it("resolves search, undo, redo, delete, and escape shortcuts", () => {
    expect(resolveViewerShortcut({ key: "f", ctrlKey: true })).toBe("open-search");
    expect(resolveViewerShortcut({ key: "F", metaKey: true })).toBe("open-search");
    expect(resolveViewerShortcut({ key: "z", ctrlKey: true })).toBe("undo");
    expect(resolveViewerShortcut({ key: "Z", metaKey: true })).toBe("undo");
    expect(resolveViewerShortcut({ key: "z", ctrlKey: true, shiftKey: true })).toBe("redo");
    expect(resolveViewerShortcut({ key: "Z", metaKey: true, shiftKey: true })).toBe("redo");
    expect(resolveViewerShortcut({ key: "y", ctrlKey: true })).toBe("redo");
    expect(resolveViewerShortcut({ key: "Y", metaKey: true })).toBe("redo");
    expect(resolveViewerShortcut({ key: "Delete" })).toBe("delete-selected");
    expect(resolveViewerShortcut({ key: "Backspace" })).toBe("delete-selected");
    expect(resolveViewerShortcut({ key: "Escape" })).toBe("escape");
  });

  it("ignores non-Escape shortcuts when focus is inside editable targets", () => {
    expect(
      resolveViewerShortcut({ key: "f", ctrlKey: true, target: { tagName: "INPUT" } }),
    ).toBeNull();
    expect(
      resolveViewerShortcut({ key: "z", ctrlKey: true, target: { tagName: "textarea" } }),
    ).toBeNull();
    expect(resolveViewerShortcut({ key: "Delete", target: { tagName: "SELECT" } })).toBeNull();
    expect(
      resolveViewerShortcut({ key: "Backspace", target: { isContentEditable: true } }),
    ).toBeNull();
    expect(resolveViewerShortcut({ key: "Escape", target: { tagName: "INPUT" } })).toBe("escape");
  });

  it.each(["Delete", "Backspace"])("deletes once per physical %s press (#1252)", (key) => {
    const selection = ["first", "second"];
    const removed: string[] = [];
    const handlers = createHandlers({
      onDeleteSelected: () => {
        const selected = selection.shift();
        if (selected) removed.push(selected);
      },
    });
    const preventDefault = vi.fn();
    const press = (repeat: boolean) =>
      dispatchViewerShortcut({ key, repeat, preventDefault }, handlers);
    press(false);
    press(true);
    press(true);
    expect(removed).toEqual(["first"]);
    expect(preventDefault).toHaveBeenCalledTimes(3);
    press(false);
    expect(removed).toEqual(["first", "second"]);
    expect(preventDefault).toHaveBeenCalledTimes(4);
  });

  it.each(["Delete", "Backspace"])("preserves native %s editing and read-only mode", (key) => {
    const preventDefault = vi.fn();
    const handlers = createHandlers();
    const preventNavigation = vi.fn();
    for (const repeat of [false, true]) {
      const event = { key, repeat, preventDefault };
      dispatchViewerShortcut({ ...event, target: { tagName: "input" } }, handlers);
      dispatchViewerShortcut({ ...event, target: { isContentEditable: true } }, handlers);
      dispatchViewerShortcut(
        { ...event, preventDefault: preventNavigation },
        { ...handlers, readOnly: true },
      );
    }
    expect(handlers.onDeleteSelected).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
    expect(preventNavigation).toHaveBeenCalledTimes(2);
  });

  it("ignores editing commands during composition even outside text inputs (#1190)", () => {
    const handlers = createHandlers();
    const preventDefault = vi.fn();
    for (const flag of [{ isComposing: true }, { keyCode: 229 }]) {
      for (const binding of [
        { key: "Delete" },
        { key: "Backspace" },
        { key: "z", ctrlKey: true },
        { key: "z", metaKey: true, shiftKey: true },
        { key: "y", ctrlKey: true },
      ]) {
        dispatchViewerShortcut({ ...flag, ...binding, preventDefault }, handlers);
      }
    }
    expect(handlers.onDeleteSelected).not.toHaveBeenCalled();
    expect(handlers.onUndo).not.toHaveBeenCalled();
    expect(handlers.onRedo).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it("detects Shadow DOM editable targets via composedPath()[0]", () => {
    const event = {
      key: "Backspace",
      target: { tagName: "VELLUM-VIEWER" },
      composedPath: () => [{ tagName: "INPUT" } as unknown as EventTarget],
    };
    expect(isEditableTarget(event)).toBe(true);
    expect(resolveViewerShortcut(event)).toBeNull();
  });

  it("ignores unbound keys and Alt-modified combinations", () => {
    expect(resolveViewerShortcut({ key: "f", ctrlKey: true, altKey: true })).toBeNull();
    expect(resolveViewerShortcut({ key: "z", ctrlKey: true, altKey: true })).toBeNull();
    expect(resolveViewerShortcut({ key: "Delete", ctrlKey: true })).toBeNull();
    expect(resolveViewerShortcut({ key: "a" })).toBeNull();
    expect(resolveViewerShortcut({ key: "f", ctrlKey: true, shiftKey: true })).toBeNull();
  });

  it("dispatches Escape in priority order: signature modal -> search -> tool/selection", () => {
    const modalPrevent = vi.fn();
    const modalHandlers = createHandlers({
      signatureModalOpen: true,
      searchOpen: true,
      hasActiveToolOrSelection: true,
    });
    dispatchViewerShortcut({ key: "Escape", preventDefault: modalPrevent }, modalHandlers);
    expect(modalPrevent).toHaveBeenCalledOnce();
    expect(modalHandlers.onCloseSignatureModal).toHaveBeenCalledOnce();
    expect(modalHandlers.onCloseSearch).not.toHaveBeenCalled();
    expect(modalHandlers.onResetSelection).not.toHaveBeenCalled();

    const searchHandlers = createHandlers({ searchOpen: true, hasActiveToolOrSelection: true });
    dispatchViewerShortcut({ key: "Escape", preventDefault: vi.fn() }, searchHandlers);
    expect(searchHandlers.onCloseSearch).toHaveBeenCalledOnce();
    expect(searchHandlers.onResetSelection).not.toHaveBeenCalled();

    const selectHandlers = createHandlers({ hasActiveToolOrSelection: true });
    dispatchViewerShortcut({ key: "Escape", preventDefault: vi.fn() }, selectHandlers);
    expect(selectHandlers.onResetSelection).toHaveBeenCalledOnce();
  });

  it("guards document-scoped actions when no document or target state exists", () => {
    const noDocHandlers = createHandlers({ hasDocument: false });
    const preventDefault = vi.fn();
    dispatchViewerShortcut({ key: "f", ctrlKey: true, preventDefault }, noDocHandlers);
    dispatchViewerShortcut({ key: "z", ctrlKey: true, preventDefault }, noDocHandlers);
    dispatchViewerShortcut({ key: "Delete", preventDefault }, noDocHandlers);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(noDocHandlers.onOpenSearch).not.toHaveBeenCalled();
    expect(noDocHandlers.onUndo).not.toHaveBeenCalled();
    expect(noDocHandlers.onDeleteSelected).not.toHaveBeenCalled();

    const disabledHandlers = createHandlers({
      canUndo: false,
      canRedo: false,
      hasSelectedAnnotation: false,
    });
    dispatchViewerShortcut({ key: "z", ctrlKey: true, preventDefault }, disabledHandlers);
    dispatchViewerShortcut({ key: "y", ctrlKey: true, preventDefault }, disabledHandlers);
    dispatchViewerShortcut({ key: "Delete", preventDefault }, disabledHandlers);
    expect(disabledHandlers.onUndo).not.toHaveBeenCalled();
    expect(disabledHandlers.onRedo).not.toHaveBeenCalled();
    expect(disabledHandlers.onDeleteSelected).not.toHaveBeenCalled();
  });
});
