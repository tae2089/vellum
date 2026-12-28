import { describe, expect, it } from "vitest";
import type { LayoutLine } from "../../src/adapters/docx/docx-layout-types.js";
import { lineBaseline } from "../../src/adapters/docx/docx-page/list-marker.js";

const line = (extra: object) =>
  ({ y: 100, height: 40, runs: [{ style: { fontSize: 20 } }], ...extra }) as unknown as LayoutLine;

describe("#2875 a line may set its own baseline", () => {
  it("uses the offset from the line top and the default otherwise", () => {
    expect(lineBaseline(line({}))).toBe(100 + 20 * 0.85);
    expect(lineBaseline(line({ baseline: 31 }))).toBe(131);
  });
});
