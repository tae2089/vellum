import { describe, expect, it } from "vitest";
import { isForbiddenPdfAction } from "../src/document-resource-policy.js";

describe("PDF action choices (#1162)", () => {
  it("keeps GoTo local to the document", () => {
    expect(isForbiddenPdfAction({ type: "GoTo" })).toBe(false);
    expect(isForbiddenPdfAction({ type: " goto " })).toBe(false);
    expect(isForbiddenPdfAction({ type: "GoTo", url: "https://example.org/" })).toBe(true);
  });

  it.each([
    "http://example.org/",
    "https://example.org/guide?page=1#section",
    "mailto:reader@example.org",
    "tel:+12025550123",
  ])("allows a supported URI with a target (%s)", (url) => {
    expect(isForbiddenPdfAction({ type: " Uri ", url: `  ${url}  ` })).toBe(false);
  });

  it("requires an explicit supported action even with a valid URL", () => {
    const url = "https://example.org/";
    expect(isForbiddenPdfAction({})).toBe(true);
    expect(isForbiddenPdfAction({ url })).toBe(true);
    expect(isForbiddenPdfAction({ type: "Other", url })).toBe(true);
  });

  it.each([undefined, "", "  ", "guide.pdf", "https://", "mailto:", "tel:"])(
    "rejects a missing or incomplete URI target (%s)",
    (url) => {
      expect(isForbiddenPdfAction({ type: "URI", url })).toBe(true);
    },
  );
});
