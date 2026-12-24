import { describe, expect, it, vi } from "vitest";
import { scrollToPageSlot } from "../src/controllers/viewport-dom.js";

function createFakeRoot(offsetTop: number, scrollTop = 0, clientHeight = 600) {
  const scrollTo = vi.fn();
  const viewport = { scrollTop, clientHeight, scrollTo };
  const slot = { offsetTop };
  const root = {
    querySelector(selector: string) {
      if (selector === ".viewport") return viewport;
      if (selector.startsWith('.page-slot[data-page="')) return slot;
      return null;
    },
  } as unknown as ParentNode;
  return { root, scrollTo };
}

describe("scrollToPageSlot", () => {
  it("uses smooth scrolling for nearby page jumps", () => {
    const { root, scrollTo } = createFakeRoot(624, 0, 600);
    scrollToPageSlot(root, 2);
    expect(scrollTo).toHaveBeenCalledWith({ top: 600, behavior: "smooth" });
  });

  it("uses instant scrolling for far page jumps (> 2 * clientHeight)", () => {
    const { root, scrollTo } = createFakeRoot(50_024, 0, 600);
    scrollToPageSlot(root, 50);
    expect(scrollTo).toHaveBeenCalledWith({ top: 50_000, behavior: "auto" });
  });
});
