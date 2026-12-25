import { afterEach, describe, expect, it, vi } from "vitest";
import { ViewportScrollSync } from "../src/controllers/viewport-scroll.js";

describe("Phase 31 Batch 22 — ViewportScrollSync rAF Throttling (#410)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("coalesces burst scroll events into a single requestAnimationFrame callback and cancels on detach", () => {
    const rafQueue: FrameRequestCallback[] = [];
    const cancelled: number[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      cancelled.push(id);
    });

    const listeners = new Map<string, () => void>();
    const viewport = {
      scrollTop: 0,
      clientHeight: 600,
      querySelectorAll: vi.fn(() => []),
      addEventListener: vi.fn((event: string, fn: () => void) => {
        listeners.set(event, fn);
      }),
      removeEventListener: vi.fn((event: string) => {
        listeners.delete(event);
      }),
    } as unknown as HTMLElement;

    const detected: number[] = [];
    const sync = new ViewportScrollSync();
    sync.attach(
      viewport,
      (p) => detected.push(p),
      () => 3,
    );

    const onScroll = listeners.get("scroll");
    expect(onScroll).toBeDefined();
    onScroll?.();
    onScroll?.();
    onScroll?.();
    expect(rafQueue).toHaveLength(1);
    expect(viewport.querySelectorAll).not.toHaveBeenCalled();

    rafQueue[0]?.(16);
    expect(viewport.querySelectorAll).toHaveBeenCalledTimes(1);
    expect(detected).toEqual([3]);

    // Pending rAF is cancelled on detach()
    onScroll?.();
    expect(rafQueue).toHaveLength(2);
    sync.detach();
    expect(cancelled).toEqual([2]);
  });
});
