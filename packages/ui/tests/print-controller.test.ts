import { describe, expect, it } from "vitest";
import { buildPrintDocumentHtml } from "../src/controllers/print-controller.js";

describe("print-controller", () => {
  it("builds print HTML with escaped title and full-page image elements", () => {
    const html = buildPrintDocumentHtml(
      ["data:image/png;base64,AAA=", "data:image/png;base64,BBB="],
      'Report <2026> & "Final"',
    );
    expect(html).toContain("@page { margin: 0; }");
    expect(html).toContain("Report &lt;2026&gt; &amp; &quot;Final&quot;");
    expect(html).toContain('alt="Page 1"');
    expect(html).toContain('alt="Page 2"');
  });
});
