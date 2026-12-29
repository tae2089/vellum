import { expect, test } from "vitest";
import { decodePptxArchiveBinary } from "../../src/worker/pptx-wasm-decode.js";

const chartXml =
  '<c:chartSpace><c:style val="42"/><c:chart><c:plotArea><c:barChart><c:ser><c:spPr><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></c:spPr><c:val><c:v>2</c:v></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>';

function presentationBytes(slides: unknown[]): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify({ ok: true, presentation: { slides } }));
  const bytes = new Uint8Array(8 + json.length);
  bytes.set(new TextEncoder().encode("VPW1"));
  new DataView(bytes.buffer).setUint32(4, json.length, true);
  bytes.set(json, 8);
  return bytes;
}

test("#3939 PPTX chart hydration shares the parsed model only inside a slide with the same resolved theme", () => {
  const ref = { x: 0, y: 0, width: 100, height: 80, chartPath: "ppt/charts/chart1.xml", chartXml };
  const slide = (accent1: string) => ({
    chartTheme: { accent1, dk1: "#191940", lt1: "#eeddcc" },
    charts: [ref],
    elements: [{ kind: "chart", item: { ...ref, x: 36 } }],
  });
  const decoded = decodePptxArchiveBinary(presentationBytes([slide("#bd208e"), slide("#449900")]));
  if (!decoded?.ok) throw new Error("Could not decode VPW1 fixture");
  const [first, second] = decoded.presentation.slides as Array<{
    charts: Array<{ chart: unknown }>;
    elements: Array<{ item: { x: number; chart: unknown } }>;
  }>;
  expect(first).not.toHaveProperty("chartTheme");
  expect(first?.charts[0]?.chart).toBe(first?.elements[0]?.item.chart);
  expect(first?.elements[0]?.item.x).toBe(36);
  expect(first?.charts[0]?.chart).toMatchObject({
    series: [{ color: "#bd208e" }],
    styleSurface: { background: "#191940", foreground: "#eeddcc" },
  });
  expect(second?.charts[0]?.chart).toMatchObject({ series: [{ color: "#449900" }] });
});

test("#3939 reports only unsupported renderer presets after PPTX decoding", () => {
  const supported = decodePptxArchiveBinary(
    presentationBytes([{ images: [{ shapeType: "ellipse" }] }]),
  );
  const fallback = decodePptxArchiveBinary(
    presentationBytes([{ textBoxes: [{ shapeType: "unknownPreset" }] }]),
  );
  expect(supported?.ok && supported.presentation.warnings).toBeUndefined();
  expect(fallback?.ok && fallback.presentation.warnings).toEqual([
    "Some PPTX shapes use unsupported presets and are shown as rectangles.",
  ]);
});
