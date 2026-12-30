import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_VIEWER_HOTKEYS,
  eventToKeyCombo,
  HotkeyRegistry,
  normalizeKeyCombo,
} from "../src/controllers/hotkey-manager.js";

describe("phase 37.4 customizable hotkey registry", () => {
  it("normalizes key combos and keyboard events canonically", () => {
    expect(normalizeKeyCombo("Shift+Control+K")).toBe("ctrl+shift+k");
    expect(normalizeKeyCombo("Cmd+F")).toBe("meta+f");
    expect(normalizeKeyCombo(" ")).toBe("space");
    expect(eventToKeyCombo({ key: "Z", ctrlKey: true, shiftKey: true })).toBe("ctrl+shift+z");
    expect(eventToKeyCombo({ key: " " })).toBe("space");
  });

  it("gives the latest registration and reassignment sole ownership of a combo", () => {
    const registry = new HotkeyRegistry();
    const first = vi.fn();
    const second = vi.fn();
    const reassigned = vi.fn();
    registry.register("first", "s", first, "firstShortcut");
    registry.register("second", "S", second);
    expect(registry.getActionForCombo("s")).toBe("second");
    registry.register("reassigned", "x", reassigned, "replacementShortcut");

    expect(registry.rebind("reassigned", "s").conflictAction).toBe("second");
    expect(registry.getBindings()).toEqual([
      { action: "first", combo: "", descriptionKey: "firstShortcut" },
      { action: "second", combo: "" },
      { action: "reassigned", combo: "s", descriptionKey: "replacementShortcut" },
    ]);
    expect(registry.getActionForCombo("s")).toBe("reassigned");
    expect(registry.getActionForCombo("")).toBeNull();
    expect(registry.getActionForCombo("  ")).toBeNull();
    expect(registry.getActionForCombo("Control")).toBeNull();

    const event = { key: "s", preventDefault: vi.fn() } as unknown as KeyboardEvent;
    expect(registry.handleKeyDown(event)).toBe(true);
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    expect(reassigned).toHaveBeenCalledExactlyOnceWith(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
  });

  it("applies the same ownership rule to defaults and preserves the literal Space key", () => {
    const registry = new HotkeyRegistry([
      { action: "first", combo: " " },
      { action: "second", combo: "space" },
    ]);
    expect(registry.getActionForCombo(" ")).toBe("second");
    expect(registry.getActionForCombo("Shift+Control")).toBeNull();
    expect(registry.getBindings()).toEqual([
      { action: "first", combo: "" },
      { action: "second", combo: "space" },
    ]);
  });

  it("registers, rebinds with conflict detection, unbinds, and dispatches handlers", () => {
    const registry = new HotkeyRegistry(DEFAULT_VIEWER_HOTKEYS);
    const onCapture = vi.fn();
    registry.register("capture-frame", "s", onCapture);

    const handled = registry.handleKeyDown({
      key: "s",
      target: { tagName: "DIV" },
    } as unknown as KeyboardEvent);
    expect(handled).toBe(true);
    expect(onCapture).toHaveBeenCalledTimes(1);

    // Ignores bare keys inside editable inputs
    const ignored = registry.handleKeyDown({
      key: "s",
      target: { tagName: "INPUT" },
    } as unknown as KeyboardEvent);
    expect(ignored).toBe(false);
    expect(onCapture).toHaveBeenCalledTimes(1);

    // Conflict detection when rebinding to an already assigned combo
    const conflict = registry.rebind("capture-frame", "ctrl+f");
    expect(conflict.conflictAction).toBe("search");
    expect(registry.getActionForCombo("ctrl+f")).toBe("capture-frame");

    // Rebinding works with modifier combos even when target is an input
    const modHandled = registry.handleKeyDown({
      key: "f",
      ctrlKey: true,
      target: { tagName: "INPUT" },
    } as unknown as KeyboardEvent);
    expect(modHandled).toBe(true);
    expect(onCapture).toHaveBeenCalledTimes(2);

    expect(registry.unbind("capture-frame")).toBe(true);
    expect(registry.getActionForCombo("ctrl+f")).toBeNull();
  });
});
