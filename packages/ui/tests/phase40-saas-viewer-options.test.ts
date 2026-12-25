import { describe, expect, it, vi } from "vitest";
import {
  applySaasViewerHostStyles,
  shouldBlockContextMenu,
  shouldKeepToolAfterAction,
} from "../src/controllers/viewer-saas-options.js";

describe("Phase 40: SaaS viewer compatibility options", () => {
  it("applies CSS custom properties for forms, text selection, and redaction colors", () => {
    const props = new Map<string, string>();
    const host = { style: { setProperty: vi.fn((k: string, v: string) => props.set(k, v)) } };

    applySaasViewerHostStyles(host, {
      disableForms: true,
      disableTextSelection: true,
      redactionFillColor: "#111827",
      redactionOutlineColor: "#2563eb",
    });

    expect(props.get("--vellum-forms-display")).toBe("none");
    expect(props.get("--vellum-text-select")).toBe("none");
    expect(props.get("--vellum-redaction-fill")).toBe("#111827");
    expect(props.get("--vellum-redaction-outline")).toBe("#2563eb");
    expect(shouldBlockContextMenu({ disableContextMenu: true })).toBe(true);
    expect(shouldKeepToolAfterAction({ keepSelectedTool: true })).toBe(true);
  });
});
