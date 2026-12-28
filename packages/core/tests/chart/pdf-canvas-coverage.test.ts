import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import { PdfChartCanvas } from "../../src/adapters/office-chart/pdf-canvas.js";

const ADAPTERS = resolve(import.meta.dirname, "../../src/adapters");

/** The chart renderer's sources; `office-charts-omml` draws PPTX shapes, not charts. */
const sources = () =>
  [
    ...readdirSync(ADAPTERS).filter((name) => /^office-chart-.*\.ts$/.test(name)),
    ...readdirSync(resolve(ADAPTERS, "office-chart"))
      .filter((name) => name.endsWith(".ts") && name !== "pdf-canvas.ts")
      .map((name) => `office-chart/${name}`),
  ].map((name) => readFileSync(resolve(ADAPTERS, name), "utf8"));

test("#3472 the PDF canvas has every canvas member the chart renderer uses", () => {
  const code = sources().join("\n");
  // Every context is named `ctx`; another name would slip past the list below.
  const names = [...code.matchAll(/(\w+)\??: (?:Offscreen)?Canvas\w*RenderingContext2D/g)];
  expect([...new Set(names.map((m) => m[1]))]).toEqual(["ctx"]);
  const used = [...new Set([...code.matchAll(/\bctx\??\.(\w+)/g)].map((m) => m[1] ?? ""))];
  expect(used).toContain("fillRect");
  const missing = used.filter((name) => {
    const member = Object.getOwnPropertyDescriptor(PdfChartCanvas.prototype, name);
    if (!member) return true;
    // A property the renderer assigns needs a setter, or the value is silently lost.
    return new RegExp(`\\bctx\\.${name} =[^=]`).test(code) && !member.set;
  });
  expect(missing).toEqual([]);
});
