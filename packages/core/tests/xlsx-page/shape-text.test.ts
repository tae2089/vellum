import { expect, test } from "vitest";
import { parseShapeStyle, positionShapeRuns } from "../../src/adapters/xlsx/xlsx-shape.js";

const r = (s: string) => `<a:r><a:t>${s}</a:t></a:r>`;
const box = { x: 0, y: 0, width: 65, height: 100 };
function layout(para: string, props = "", bounds = box) {
  const style = parseShapeStyle(`<xdr:txBody><a:bodyPr ${props}/><a:p>${para}</a:p></xdr:txBody>`);
  const runs = positionShapeRuns(
    { fromRow: 0, toRow: 0, fromCol: 0, toCol: 0, ...style },
    bounds,
    (s) => s.length * 6,
  );
  return { text: style.text, runs };
}

test("shape text wraps, preserves explicit line breaks and uses top-left defaults #2603", () => {
  const { text, runs } = layout(`${r("One two three")}<a:br/>${r("four")}`);
  expect(text).toBe("One two three\nfour");
  expect(new Set(runs.map((run) => run.y)).size).toBe(3);
  expect(runs[0]?.y).toBeLessThan(25);
  for (const run of runs) {
    expect(run.x - run.width / 2).toBeGreaterThanOrEqual(0);
    expect(run.x + run.width / 2).toBeLessThanOrEqual(box.width);
  }
});

test("paragraph bullets and alignment and tight vertical East Asian text are honored #2603", () => {
  const { runs } = layout(`<a:pPr algn="r"><a:buChar char="•"/></a:pPr>${r("End")}`, 'anchor="b"');
  expect(runs.map((run) => run.text).join("")).toContain("•");
  expect(runs.at(-1)?.y).toBeGreaterThan(75);
  expect(runs.at(-1)?.x).toBeGreaterThan(40);
  const { runs: vertical } = layout(r("한글"), 'vert="eaVert"');
  expect(vertical.map((run) => run.text)).toEqual(["한", "글"]);
  expect(vertical[0]?.x).toBe(vertical[1]?.x);
  expect(vertical[0]?.y).toBeLessThan(vertical[1]?.y ?? 0);
});
