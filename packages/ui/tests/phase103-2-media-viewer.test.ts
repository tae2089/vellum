import { createMediaAnnotation } from "@vellum-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VellumMediaViewerElement } from "../src/components/media-viewer.js";
import {
  computeCaptureDimensions,
  resolveMediaErrorMessage,
} from "../src/components/media-viewer-helpers.js";

function collectMarkupText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(collectMarkupText).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const tpl = value as { strings: TemplateStringsArray; values: unknown[] };
    let out = "";
    for (let i = 0; i < tpl.strings.length; i++) {
      out += tpl.strings[i] ?? "";
      if (i < tpl.values.length) out += collectMarkupText(tpl.values[i]);
    }
    return out;
  }
  return "";
}

function createFakeDocument(initialState: DocumentVisibilityState = "visible") {
  const listeners = new Map<string, Set<EventListener>>();
  const doc = {
    visibilityState: initialState,
    addEventListener(type: string, fn: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string) {
      for (const fn of listeners.get(type) ?? []) {
        fn({ type } as Event);
      }
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
    createElement(tag: string) {
      if (tag !== "canvas") return {};
      const canvas = {
        width: 0,
        height: 0,
        drawCalls: [] as Array<{ w: number; h: number }>,
        getContext: () => ({
          drawImage: (_src: unknown, _x: number, _y: number, w: number, h: number) => {
            canvas.drawCalls.push({ w, h });
          },
          fillRect: vi.fn(),
          fillText: vi.fn(),
          fillStyle: "",
          font: "",
        }),
        toDataURL: () => `data:image/png;base64,${canvas.width}x${canvas.height}`,
      };
      return canvas;
    },
  };
  return doc;
}

function attachShadowVideo(
  el: VellumMediaViewerElement,
  video: Partial<HTMLVideoElement> | null,
): void {
  Object.defineProperty(el, "performUpdate", { configurable: true, value: () => {} });
  Object.defineProperty(el, "shadowRoot", {
    configurable: true,
    value: {
      adoptedStyleSheets: [],
      appendChild: () => {},
      querySelector: (selector: string) => {
        if (selector === "video" || selector === "video, audio") return video;
        return null;
      },
    },
  });
}

describe("Phase 103-2 media viewer guards (#1200, #1239, #1357, #1371, #1622)", () => {
  const originalDocument = globalThis.document;

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalDocument === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: originalDocument,
      });
    }
  });

  it("#1200 exposes timestamp-only summary delegation without personal fields", () => {
    const el = new VellumMediaViewerElement();
    el.annotations = [
      createMediaAnnotation({
        id: "n1",
        startSec: 3.75,
        endSec: 9.25,
        author: "Alpha",
        content: "@Beta sensitive note",
        createdAt: "2026-12-27T00:00:00.000Z",
      }),
    ];
    const json = el.exportTimestampSummaryJson(["n1"]);
    const parsed = JSON.parse(json) as { restorable: boolean; items: unknown[] };
    expect(parsed.restorable).toBe(false);
    expect(parsed.items).toEqual([{ kind: "interval", startSec: 3.75, endSec: 9.25 }]);
    expect(json).not.toContain("Alpha");
    expect(json).not.toContain("sensitive note");
  });

  it("#1239 pauses only opted-in viewers on hidden tab, preserves time/notes, and cleans up listeners", () => {
    const fakeDoc = createFakeDocument("visible");
    Object.defineProperty(globalThis, "document", { configurable: true, value: fakeDoc });

    const optIn = new VellumMediaViewerElement();
    optIn.pauseOnHiddenTab = true;
    optIn.src = "clip.mp4";
    optIn.duration = 30;
    optIn.currentTime = 11.4;
    optIn.playing = true;
    optIn.annotations = [
      createMediaAnnotation({ id: "a1", startSec: 5, author: "Synth", content: "Keep me" }),
    ];
    const pauseSpyA = vi.fn();
    const videoA = {
      paused: false,
      ended: false,
      currentTime: 11.4,
      duration: 30,
      pause: () => {
        videoA.paused = true;
        pauseSpyA();
      },
      play: vi.fn(),
    } as unknown as HTMLVideoElement;
    attachShadowVideo(optIn, videoA);

    const optOut = new VellumMediaViewerElement();
    expect(optOut.pauseOnHiddenTab).toBe(false);
    optOut.src = "clip2.mp4";
    optOut.duration = 30;
    optOut.currentTime = 7.2;
    optOut.playing = true;
    const pauseSpyB = vi.fn();
    const videoB = {
      paused: false,
      ended: false,
      currentTime: 7.2,
      duration: 30,
      pause: pauseSpyB,
      play: vi.fn(),
    } as unknown as HTMLVideoElement;
    attachShadowVideo(optOut, videoB);

    // Repeated connect calls must stay idempotent (2 viewers => 2 listeners).
    optIn.connectedCallback();
    optIn.connectedCallback();
    optOut.connectedCallback();
    expect(fakeDoc.listenerCount("visibilitychange")).toBe(2);

    const toggles: CustomEvent[] = [];
    optIn.addEventListener("vellum-media-toggle", (e) => toggles.push(e as CustomEvent));

    // Plain window blur (while page remains visible) must NOT pause playback.
    fakeDoc.visibilityState = "visible";
    fakeDoc.dispatch("blur");
    expect(pauseSpyA).not.toHaveBeenCalled();
    expect(optIn.playing).toBe(true);

    fakeDoc.visibilityState = "hidden";
    fakeDoc.dispatch("visibilitychange");

    expect(pauseSpyA).toHaveBeenCalledTimes(1);
    expect(optIn.playing).toBe(false);
    expect(optIn.currentTime).toBe(11.4);
    expect(optIn.annotations).toHaveLength(1);
    expect(toggles.at(-1)?.detail).toEqual({
      playing: false,
      currentTime: 11.4,
      reason: "visibility-hidden",
    });

    // Opt-out viewer keeps playing.
    expect(pauseSpyB).not.toHaveBeenCalled();
    expect(optOut.playing).toBe(true);

    // Returning to visible must NOT auto-resume playback.
    fakeDoc.visibilityState = "visible";
    fakeDoc.dispatch("visibilitychange");
    expect(optIn.playing).toBe(false);

    // Repeated disconnects remove listeners cleanly without throwing.
    optIn.disconnectedCallback();
    optIn.disconnectedCallback();
    optOut.disconnectedCallback();
    expect(fakeDoc.listenerCount("visibilitychange")).toBe(0);
  });

  it("#1357 makes note rows focusable and handles Enter/Space seek without play/pause toggle", () => {
    const el = new VellumMediaViewerElement();
    el.duration = 60;
    el.currentTime = 0;
    el.annotations = [
      createMediaAnnotation({
        id: "k1",
        startSec: 10,
        author: "Tester",
        content: "Jump to ten",
      }),
    ];

    const markup = collectMarkupText((el as unknown as { render(): unknown }).render());
    expect(markup).toContain('role="button"');
    expect(markup).toContain('tabindex="0"');
    expect(markup).toContain("aria-label=");

    const toggleSpy = vi.fn();
    el.addEventListener("vellum-media-toggle", toggleSpy);

    const handleNoteKeyDown = (
      el as unknown as { handleNoteKeyDown(e: KeyboardEvent, startSec: number): void }
    ).handleNoteKeyDown.bind(el);

    const enterPrevent = vi.fn();
    const enterStop = vi.fn();
    handleNoteKeyDown(
      {
        key: "Enter",
        preventDefault: enterPrevent,
        stopPropagation: enterStop,
      } as unknown as KeyboardEvent,
      10,
    );
    expect(el.currentTime).toBe(10);
    expect(enterPrevent).toHaveBeenCalledTimes(1);
    expect(enterStop).toHaveBeenCalledTimes(1);
    expect(toggleSpy).not.toHaveBeenCalled();

    el.currentTime = 0;
    const spacePrevent = vi.fn();
    const spaceStop = vi.fn();
    handleNoteKeyDown(
      {
        key: " ",
        preventDefault: spacePrevent,
        stopPropagation: spaceStop,
      } as unknown as KeyboardEvent,
      10,
    );
    expect(el.currentTime).toBe(10);
    expect(spacePrevent).toHaveBeenCalledTimes(1);
    expect(spaceStop).toHaveBeenCalledTimes(1);
    expect(toggleSpy).not.toHaveBeenCalled();
  });

  it("#1371 preserves native video aspect ratio for portrait, 4:3, and 16:9 captures", () => {
    expect(computeCaptureDimensions(180, 320)).toEqual({ width: 180, height: 320 });
    expect(computeCaptureDimensions(640, 480)).toEqual({ width: 640, height: 480 });
    expect(computeCaptureDimensions(1280, 720)).toEqual({ width: 1280, height: 720 });
    expect(computeCaptureDimensions(8192, 4096, 4096)).toEqual({ width: 4096, height: 2048 });
    expect(computeCaptureDimensions(0, 320)).toBeNull();

    const fakeDoc = createFakeDocument("visible");
    Object.defineProperty(globalThis, "document", { configurable: true, value: fakeDoc });

    const cases: Array<[number, number]> = [
      [180, 320],
      [320, 240],
      [320, 180],
    ];
    for (const [videoWidth, videoHeight] of cases) {
      const el = new VellumMediaViewerElement();
      el.src = `sample-${videoWidth}x${videoHeight}.mp4`;
      el.duration = 6;
      el.currentTime = 2;
      attachShadowVideo(el, {
        readyState: 2,
        videoWidth,
        videoHeight,
        duration: 6,
      } as HTMLVideoElement);

      const captured: CustomEvent[] = [];
      el.addEventListener("vellum-frame-captured", (e) => captured.push(e as CustomEvent));
      const dataUrl = el.captureFrameSnapshot();

      expect(dataUrl).toBe(`data:image/png;base64,${videoWidth}x${videoHeight}`);
      expect(captured).toHaveLength(1);
      expect(captured[0]?.detail).toMatchObject({
        width: videoWidth,
        height: videoHeight,
        isPlaceholder: false,
      });
    }
  });

  it("#1622 blocks fake frame capture and 0.1s notes on broken media and restores cleanly", () => {
    const fakeDoc = createFakeDocument("visible");
    Object.defineProperty(globalThis, "document", { configurable: true, value: fakeDoc });

    const el = new VellumMediaViewerElement();
    el.locale = "ko";
    const captured: CustomEvent[] = [];
    const addedNotes: CustomEvent[] = [];
    const errors: CustomEvent[] = [];
    el.addEventListener("vellum-frame-captured", (e) => captured.push(e as CustomEvent));
    el.addEventListener("vellum-add-timecode-note", (e) => addedNotes.push(e as CustomEvent));
    el.addEventListener("vellum-media-error", (e) => errors.push(e as CustomEvent));

    // Start on valid 6s MP4 with an unsent draft.
    el.src = "valid.mp4";
    el.duration = 6;
    (el as unknown as { draftNote: string }).draftNote = "valid draft";
    attachShadowVideo(el, {
      readyState: 2,
      videoWidth: 320,
      videoHeight: 180,
      duration: 6,
      pause: vi.fn(),
    } as unknown as HTMLVideoElement);

    // Switch to broken MP4.
    el.src = "broken.mp4";
    el.willUpdate(new Map([["src", "valid.mp4"]]));
    attachShadowVideo(el, {
      readyState: 0,
      videoWidth: 0,
      videoHeight: 0,
      duration: Number.NaN,
      error: { code: 4 } as MediaError,
      pause: vi.fn(),
    } as unknown as HTMLVideoElement);

    (el as unknown as { onMediaError(e: Event): void }).onMediaError({
      target: { error: { code: 4 } },
    } as unknown as Event);

    expect(errors).toHaveLength(1);
    const brokenMarkup = collectMarkupText((el as unknown as { render(): unknown }).render());
    expect(brokenMarkup).toContain('role="alert"');
    expect(brokenMarkup).toContain("--:--.-");
    expect(brokenMarkup).not.toContain("00:00.1");
    expect(brokenMarkup).toContain(resolveMediaErrorMessage(4, "ko"));

    el.seekTo(10);
    expect(el.currentTime).toBe(0);
    el.togglePlay();
    expect(el.playing).toBe(false);
    expect(el.captureFrameSnapshot()).toBeNull();
    expect(captured).toHaveLength(0);

    (el as unknown as { draftNote: string }).draftNote = "QA broken";
    (el as unknown as { handleSubmitNote(e: Event): void }).handleSubmitNote({
      preventDefault: vi.fn(),
    } as unknown as Event);
    expect(addedNotes).toHaveLength(0);

    // Switch back to valid MP4 -> error clears, draft restores, capture works again.
    el.src = "valid.mp4";
    el.willUpdate(new Map([["src", "broken.mp4"]]));
    expect((el as unknown as { draftNote: string }).draftNote).toBe("valid draft");
    attachShadowVideo(el, {
      readyState: 2,
      videoWidth: 320,
      videoHeight: 180,
      duration: 6,
      pause: vi.fn(),
    } as unknown as HTMLVideoElement);
    (el as unknown as { onLoadedMetadata(e: Event): void }).onLoadedMetadata({
      target: { duration: 6, readyState: 2, videoWidth: 320, videoHeight: 180 },
    } as unknown as Event);
    expect(el.duration).toBe(6);
    expect(el.captureFrameSnapshot()).toBe("data:image/png;base64,320x180");
    expect(captured).toHaveLength(1);
    expect(captured[0]?.detail.isPlaceholder).toBe(false);

    // Synthetic preview mode without src tags output as placeholder.
    const previewEl = new VellumMediaViewerElement();
    previewEl.src = "";
    previewEl.duration = 10;
    previewEl.addEventListener("vellum-frame-captured", (e) => captured.push(e as CustomEvent));
    expect(previewEl.captureFrameSnapshot()).toBe("data:image/png;base64,320x180");
    expect(captured[1]?.detail.isPlaceholder).toBe(true);
  });
});
