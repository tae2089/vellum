import { describe, expect, it } from "vitest";
import type { LayoutLine } from "../../src/adapters/docx/docx-layout-types.js";
import { listMarkerFont } from "../../src/adapters/docx/docx-page/list-marker.js";

const line = (extra: object) =>
  ({ runs: [{ style: { fontSize: 14 } }], listMarker: "1.", ...extra }) as unknown as LayoutLine;

describe("#2768 list marker formatting", () => {
  it("uses the marker's own style and the first run's size otherwise", () => {
    expect(listMarkerFont(line({}))).toEqual({ font: "400 14px sans-serif", color: "#111827" });
    const styled = {
      bold: true,
      italic: true,
      fontSize: 20,
      color: "#ff0000",
      fontFamily: "Malgun Gothic",
    };
    expect(listMarkerFont(line({ listMarkerStyle: styled }))).toEqual({
      font: 'italic 700 20px "Malgun Gothic", sans-serif',
      color: "#ff0000",
    });
  });
});
