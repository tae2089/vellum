import { enMessages, koMessages } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENABLED_TOOLS,
  resolveToolsHubLabel,
  VellumToolsHubElement,
} from "../src/components/tools-hub-panel.js";

describe("VellumToolsHubElement", () => {
  it("exposes all integrated Phase 19-21 tool tabs with ko/en labels", () => {
    const el = new VellumToolsHubElement();
    expect(el.getVisibleTabs()).toEqual(DEFAULT_ENABLED_TOOLS);
    expect(resolveToolsHubLabel("layers", enMessages.ui)).toBe("Layers");
    expect(resolveToolsHubLabel("security", koMessages.ui)).toBe("보안");
    expect(resolveToolsHubLabel("measurements", koMessages.ui)).toBe("측정");
    expect(resolveToolsHubLabel("diff", enMessages.ui)).toBe("Diff");
  });

  it("filters visible tabs based on enabledTools and emits tab change/close events", () => {
    const el = new VellumToolsHubElement();
    el.enabledTools = ["layers", "security"];
    expect(el.getVisibleTabs()).toEqual(["layers", "security"]);

    const events: string[] = [];
    el.addEventListener("vellum-tools-tab-change", (e) => {
      events.push(`tab:${(e as CustomEvent<string>).detail}`);
    });
    el.addEventListener("vellum-tools-close", () => {
      events.push("close");
    });

    el.toggleOpen();
    expect(el.open).toBe(true);
    el.selectTab("security");
    expect(el.activeTab).toBe("security");
    el.close();
    expect(el.open).toBe(false);
    expect(events).toEqual(["tab:security", "close"]);
  });
});
