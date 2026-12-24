import { describe, expect, it, vi } from "vitest";
import {
  A11yAnnouncer,
  handleRovingTabKeyDown,
  trapFocusInContainer,
} from "../src/controllers/a11y-controller.js";

describe("Slice 28.3 WCAG 2.1 AA accessibility (#351)", () => {
  it("invokes onEscape on Escape key inside focus trap", () => {
    const onEscape = vi.fn();
    const preventDefault = vi.fn();
    const container = { querySelectorAll: () => [] } as unknown as ParentNode;
    const handled = trapFocusInContainer(
      container,
      { key: "Escape", preventDefault } as unknown as KeyboardEvent,
      onEscape,
    );
    expect(handled).toBe(true);
    expect(preventDefault).toHaveBeenCalled();
    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it("handles roving ArrowRight/ArrowLeft/Home/End navigation across tabs", () => {
    const focuses = [vi.fn(), vi.fn(), vi.fn()];
    const tabs = focuses.map((focus) => ({ focus })) as unknown as HTMLElement[];
    const onActivate = vi.fn();
    const preventDefault = vi.fn();

    expect(
      handleRovingTabKeyDown(
        tabs,
        0,
        { key: "ArrowRight", preventDefault } as unknown as KeyboardEvent,
        onActivate,
      ),
    ).toBe(1);
    expect(focuses[1]).toHaveBeenCalled();
    expect(onActivate).toHaveBeenCalledWith(1);

    expect(
      handleRovingTabKeyDown(
        tabs,
        0,
        { key: "ArrowLeft", preventDefault } as unknown as KeyboardEvent,
        onActivate,
      ),
    ).toBe(2);
    expect(
      handleRovingTabKeyDown(tabs, 2, { key: "Home", preventDefault } as unknown as KeyboardEvent),
    ).toBe(0);
    expect(
      handleRovingTabKeyDown(tabs, 0, { key: "End", preventDefault } as unknown as KeyboardEvent),
    ).toBe(2);
  });

  it("announces and clears polite live-region status messages", () => {
    const announcer = new A11yAnnouncer();
    announcer.announce("  Page 3 of 10  ");
    expect(announcer.message).toBe("Page 3 of 10");
    announcer.clear();
    expect(announcer.message).toBe("");
  });
});
