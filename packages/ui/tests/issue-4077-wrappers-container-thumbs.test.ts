import { getMessages } from "@vellum-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasAllowedRasterMagic,
  isUnsupportedSignatureImage,
} from "../src/components/signature-upload-validate.js";
import { resolveEmptyHint } from "../src/components/viewer-notices.js";
import { computePageScrollTop, readViewportMetrics } from "../src/components/viewer-viewport.js";
import {
  attachThumbScrollEndGuard,
  thumbnailCanvasSize,
  thumbnailOffsets,
} from "../src/controllers/viewport-thumb-heights.js";

describe("issue #4077: wrappers, container CSS, viewport metrics, thumbs, and upload checks", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("reads computed paddingTop and rowGap from viewport and applies them in scrollTop calculation", () => {
    vi.stubGlobal("getComputedStyle", () => ({
      paddingTop: "12px",
      rowGap: "8px",
      gap: "8px",
    }));
    const metrics = readViewportMetrics({} as HTMLElement);
    expect(metrics).toEqual({ paddingTop: 12, rowGap: 8 });
    const pages = [
      { pageIndex: 0, width: 600, height: 800, rotation: 0 as const },
      { pageIndex: 1, width: 600, height: 800, rotation: 0 as const },
    ];
    expect(computePageScrollTop(2, pages, 1, 0, "continuous", metrics)).toBe(12 + 800 + 8);
  });

  it("computes dynamic thumbnail heights per page aspect ratio and clears scrollend guard early", () => {
    const portrait = { pageIndex: 0, width: 600, height: 1000, rotation: 0 as const };
    const landscape = { pageIndex: 1, width: 1000, height: 500, rotation: 0 as const };
    expect(thumbnailCanvasSize(portrait, 0).height).toBeGreaterThan(
      thumbnailCanvasSize(landscape, 0).height,
    );
    expect(thumbnailOffsets([portrait, landscape])[2]).toBe(
      thumbnailCanvasSize(portrait).height + thumbnailCanvasSize(landscape).height,
    );

    vi.useFakeTimers();
    const listeners = new Map<string, () => void>();
    const sidebar = {
      addEventListener: (ev: string, cb: () => void) => listeners.set(ev, cb),
      removeEventListener: (ev: string) => listeners.delete(ev),
    } as unknown as HTMLElement;
    const onSettled = vi.fn();
    attachThumbScrollEndGuard(sidebar, onSettled, 250);
    listeners.get("scrollend")?.();
    expect(onSettled).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(300);
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it("enforces explicit raster allowlist, blocks .svg/.svgz, and checks magic bytes", () => {
    expect(isUnsupportedSignatureImage({ name: "sig.png", type: "image/png" })).toBe(false);
    expect(isUnsupportedSignatureImage({ name: "sig.jpg", type: "" })).toBe(false);
    expect(isUnsupportedSignatureImage({ name: "sig.svg", type: "image/svg+xml" })).toBe(true);
    expect(isUnsupportedSignatureImage({ name: "sig.svgz", type: "" })).toBe(true);
    expect(isUnsupportedSignatureImage({ name: "sig.gif", type: "image/gif" })).toBe(true);
    expect(hasAllowedRasterMagic(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(true);
    expect(hasAllowedRasterMagic(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(
      hasAllowedRasterMagic(
        new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
      ),
    ).toBe(true);
    expect(hasAllowedRasterMagic(new Uint8Array([0x3c, 0x73, 0x76, 0x67]))).toBe(false);
  });

  it("lists expanded document format labels in empty-state hint", () => {
    const en = getMessages("en").ui;
    expect(resolveEmptyHint(en, ".dcm,.glb,.mp4,.gif,.md", "en")).toContain("DICOM");
    expect(resolveEmptyHint(en, ".dcm,.glb,.mp4,.gif,.md", "en")).toContain("3D");
    expect(resolveEmptyHint(en, ".dcm,.glb,.mp4,.gif,.md", "en")).toContain("Video");
  });
});
