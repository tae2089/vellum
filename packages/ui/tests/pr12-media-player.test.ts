import { describe, expect, it, vi } from "vitest";
import {
  eventToKeyCombo,
  HotkeyRegistry,
  normalizeKeyCombo,
} from "../src/controllers/hotkey-manager.js";

describe("PR 12 UI & hotkey regressions (#803, #933)", () => {
  it("#933 preserves literal + key, rejects modifier-only combos, and ignores bare space on buttons", () => {
    expect(normalizeKeyCombo("ctrl++")).toBe("ctrl++");
    expect(normalizeKeyCombo("ctrl+shift++")).toBe("ctrl+shift++");
    expect(normalizeKeyCombo("ctrl")).toBe("");
    expect(normalizeKeyCombo("ctrl+shift")).toBe("");
    expect(eventToKeyCombo({ key: "Control", ctrlKey: true })).toBe("");
    expect(eventToKeyCombo({ key: "+", ctrlKey: true })).toBe("ctrl++");

    const registry = new HotkeyRegistry();
    expect(() => registry.register("bad", "ctrl", () => {})).toThrow();
    expect(() => registry.rebind("bad", "shift+alt")).toThrow();

    const onZoomIn = vi.fn();
    const onPlay = vi.fn();
    registry.register("zoom-in", "ctrl++", onZoomIn);
    registry.register("play-pause", "space", onPlay);

    // Ctrl alone must not fire ctrl++.
    expect(
      registry.handleKeyDown({
        key: "Control",
        ctrlKey: true,
        target: { tagName: "DIV" },
      } as unknown as KeyboardEvent),
    ).toBe(false);
    expect(onZoomIn).not.toHaveBeenCalled();

    // Ctrl + '+' fires and prevents default.
    const prevent = vi.fn();
    expect(
      registry.handleKeyDown({
        key: "+",
        ctrlKey: true,
        target: { tagName: "DIV" },
        preventDefault: prevent,
      } as unknown as KeyboardEvent),
    ).toBe(true);
    expect(onZoomIn).toHaveBeenCalledTimes(1);
    expect(prevent).toHaveBeenCalledTimes(1);

    // Bare Space on a focused BUTTON must be ignored so native click toggles once.
    expect(
      registry.handleKeyDown({
        key: " ",
        target: { tagName: "BUTTON" },
      } as unknown as KeyboardEvent),
    ).toBe(false);
    expect(onPlay).not.toHaveBeenCalled();

    // Bare Space on non-button element handles play-pause once.
    expect(
      registry.handleKeyDown({
        key: " ",
        target: { tagName: "DIV" },
      } as unknown as KeyboardEvent),
    ).toBe(true);
    expect(onPlay).toHaveBeenCalledTimes(1);
  });

  it("#803 media viewer styles and playback element hooks exist without fake waveform generator", async () => {
    const fs = await import("node:fs/promises");
    const src = await fs.readFile(
      new URL("../src/components/media-viewer.ts", import.meta.url),
      "utf8",
    );
    expect(src).toContain("<audio");
    expect(src).toContain("<video");
    expect(src).toContain("No waveform data");
    expect(src).not.toContain("Math.sin(");
    expect(src).toContain("media.play");
    expect(src).toContain("media.pause");
    expect(src).toContain("onLoadedMetadata");
  });
});
