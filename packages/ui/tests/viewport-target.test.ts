import { expect, it } from "vitest";
import { ViewportScrollSync } from "../src/controllers/viewport-scroll.js";

it("keeps clamped requests through scrollend and detects interrupted and manual scrolls", () => {
  const slots = [0, 1, 2].map((i) => ({
    dataset: { page: String(i) },
    offsetHeight: i === 1 ? 560 : 360,
    offsetTop: [24, 400, 976][i],
  }));
  const listeners = new Map<string, () => void>();
  const viewport = {
    scrollTop: 0,
    clientHeight: 1000,
    scrollHeight: 1360,
    querySelector: () => slots[2],
    querySelectorAll: () => slots,
    addEventListener: (name: string, fn: () => void) => listeners.set(name, fn),
    removeEventListener: (name: string) => listeners.delete(name),
  };
  const detected: number[] = [];
  const sync = new ViewportScrollSync();
  sync.attach(viewport as unknown as HTMLElement, (page) => detected.push(page));
  sync.lockTarget(3);
  viewport.scrollTop = 360;
  listeners.get("scroll")?.();
  listeners.get("scrollend")?.();
  expect(detected).toEqual([]);
  viewport.scrollTop = 200;
  listeners.get("scroll")?.();
  expect(detected).toEqual([2]);
  sync.lockTarget(3);
  viewport.scrollTop = 230;
  listeners.get("scrollend")?.();
  expect(detected).toEqual([2, 2]);
  sync.detach();
});
