import { describe, expect, it, vi } from "vitest";
import {
  clearActiveViewerHost,
  dispatchDocumentHotkey,
  setActiveViewerHost,
} from "../src/controllers/keyboard-controller.js";

function fixture() {
  const body = {} as HTMLElement;
  const host = {
    viewerState: { document: { pageCount: 3 }, currentPage: 2 },
    ownerDocument: { body },
  } as unknown as Parameters<typeof dispatchDocumentHotkey>[0];
  const actions = { goToPage: vi.fn(), onZoomChange: vi.fn(), handleFitWidth: vi.fn() };
  function press(key: string, options: Partial<KeyboardEvent> = {}) {
    const preventDefault = vi.fn();
    const event = { key, composedPath: () => [host], ...options, preventDefault } as KeyboardEvent;
    const handled = dispatchDocumentHotkey(host, event, actions);
    expect(preventDefault).toHaveBeenCalledTimes(handled ? 1 : 0);
    return handled;
  }
  return { host, actions, press, body };
}

describe("default viewer navigation shortcuts (#1260)", () => {
  it("reserves body key events for the last activated viewer", () => {
    const { host, press, actions, body } = fixture();
    const options = { composedPath: () => [body] };
    expect(press("ArrowRight", options)).toBe(false);
    setActiveViewerHost(host);
    try {
      expect(press("ArrowRight", options)).toBe(true);
      expect(actions.goToPage).toHaveBeenCalledWith(3);
      expect(press("ArrowRight", { composedPath: () => [body, host.ownerDocument] })).toBe(true);
      expect(press("ArrowLeft", { composedPath: () => [fixture().host] })).toBe(false);
    } finally {
      clearActiveViewerHost(host);
    }
  });

  it("leaves composition, modified arrows, handled events, dialogs and document boundaries alone", () => {
    const { host, press, actions } = fixture();
    for (const options of [
      { isComposing: true },
      { keyCode: 229 },
      { defaultPrevented: true },
      { altKey: true },
      { shiftKey: true },
      { ctrlKey: true },
    ]) {
      expect(press("ArrowRight", options)).toBe(false);
    }
    host.viewerState.currentPage = 1;
    expect(press("ArrowLeft")).toBe(false);
    host.signatureModalOpen = true;
    expect(press("ArrowRight")).toBe(false);
    host.signatureModalOpen = false;
    host.passwordModalOpen = true;
    expect(press("ArrowRight")).toBe(false);
    expect(actions.goToPage).not.toHaveBeenCalled();
  });

  it("accepts a literal plus while leaving search and dual modifiers to other handlers", () => {
    const { press, actions } = fixture();
    expect(press("+", { metaKey: true, shiftKey: true })).toBe(true);
    expect(press("=", { metaKey: true, ctrlKey: true })).toBe(false);
    expect(press("f", { ctrlKey: true })).toBe(false);
    expect(actions.onZoomChange).toHaveBeenCalledExactlyOnceWith(0.25);
  });
});
