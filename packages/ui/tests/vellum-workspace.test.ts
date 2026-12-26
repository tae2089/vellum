import { describe, expect, it } from "vitest";
import { WorkspaceState } from "../src/components/vellum-workspace.js";

describe("WorkspaceState", () => {
  it("starts with one default tab and supports adding and switching tabs", () => {
    const ws = new WorkspaceState();
    expect(ws.tabs).toHaveLength(1);
    const firstId = ws.activeTabId;

    const second = ws.addTab("Report.pdf", "/report.pdf");
    expect(ws.tabs).toHaveLength(2);
    expect(ws.activeTabId).toBe(second.id);
    expect(ws.secondaryTabId).toBe(second.id);

    expect(ws.selectTab(firstId)).toBe(true);
    expect(ws.activeTabId).toBe(firstId);
    expect(ws.selectTab("missing")).toBe(false);
  });

  it("toggles split view and tracks secondary pane independently", () => {
    const ws = new WorkspaceState([
      { id: "a", title: "A.pdf", src: "/a.pdf" },
      { id: "b", title: "B.docx", src: "/b.docx" },
    ]);

    expect(ws.splitMode).toBe(false);
    expect(ws.toggleSplitView()).toBe(true);
    expect(ws.activeTabId).toBe("a");
    expect(ws.secondaryTabId).toBe("b");

    expect(ws.selectSecondaryTab("a")).toBe(true);
    expect(ws.secondaryTabId).toBe("a");
    expect(ws.toggleSplitView()).toBe(false);
  });

  it("opens split mode on the initial tab and closes it with one toggle (#1370)", () => {
    const ws = new WorkspaceState();
    const initial = ws.tabs[0];
    expect(ws.setSplitMode(true)).toBe(true);
    expect(ws.getTab(ws.secondaryTabId)).toBe(initial);
    ws.secondaryTabId = "";
    expect(ws.setSplitMode(true)).toBe(true);
    expect(ws.tabs).toHaveLength(1);
    expect(ws.getTab(ws.activeTabId)).toBe(initial);
    expect(ws.getTab(ws.secondaryTabId)).toBe(initial);
    const added = ws.addTab("New");
    expect(ws.activeTabId).toBe(added.id);
    expect(ws.getTab(ws.secondaryTabId)).toBe(initial);
    expect(ws.toggleSplitView()).toBe(false);
    expect(ws.setSplitMode(false)).toBe(false);
    expect(ws.splitMode).toBe(false);
  });

  it("normalizes missing secondary tabs and keeps an explicit choice on re-entry (#1370)", () => {
    const ws = new WorkspaceState([
      { id: "a", title: "A.pdf", src: "/a.pdf" },
      { id: "b", title: "B.pdf", src: "/b.pdf" },
      { id: "c", title: "C.pdf", src: "/c.pdf" },
    ]);
    ws.secondaryTabId = "missing";
    ws.setSplitMode(true);
    expect(ws.secondaryTabId).toBe("b");
    ws.selectSecondaryTab("c");
    ws.setSplitMode(false);
    ws.setSplitMode(true);
    expect(ws.activeTabId).toBe("a");
    expect(ws.secondaryTabId).toBe("c");
    ws.secondaryTabId = "";
    ws.setSplitMode(true);
    expect(ws.secondaryTabId).toBe("b");
  });

  it("prevents closing the last remaining tab and reassigns closed active/secondary tabs", () => {
    const ws = new WorkspaceState([
      { id: "a", title: "A", src: "" },
      { id: "b", title: "B", src: "" },
      { id: "c", title: "C", src: "" },
    ]);

    ws.selectTab("b");
    ws.selectSecondaryTab("b");
    expect(ws.closeTab("b")).toBe(true);
    expect(ws.tabs.map((t) => t.id)).toEqual(["a", "c"]);
    expect(ws.activeTabId).toBe("c");
    expect(ws.secondaryTabId).toBe("a");

    expect(ws.closeTab("a")).toBe(true);
    expect(ws.tabs).toHaveLength(1);
    expect(ws.closeTab("c")).toBe(false);
  });
});
