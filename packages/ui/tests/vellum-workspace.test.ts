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
