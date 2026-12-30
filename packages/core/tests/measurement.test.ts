import { SaxesParser } from "saxes";
import { describe, expect, it } from "vitest";
import { VellumError } from "../src/errors.js";
import {
  calibrateScaleFromReference,
  exportMeasurementsJson,
  exportMeasurementsXfdf,
  formatMeasurement,
  importMeasurementsJson,
  type MeasurementItem,
  measureDistance,
  measurePerimeter,
  measurePolygonArea,
} from "../src/measurement.js";

describe("measurement", () => {
  const scale = { pixelsPerUnit: 10, unit: "mm" as const };

  it("computes distance, perimeter, polygon area, and reference scale calibration", () => {
    expect(measureDistance({ x: 0, y: 0 }, { x: 30, y: 40 }, scale)).toBeCloseTo(5);

    const rect = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 50 },
      { x: 0, y: 50 },
    ];
    expect(measurePerimeter(rect, scale, true)).toBeCloseTo(30);
    expect(measurePolygonArea(rect, scale)).toBeCloseTo(50);

    const calibrated = calibrateScaleFromReference({ x: 0, y: 0 }, { x: 200, y: 0 }, 2, "m");
    expect(calibrated).toEqual({ pixelsPerUnit: 100, unit: "m" });
  });

  it.each([
    ["coincident points", { x: 0, y: 0 }, 10],
    ["zero real length", { x: 100, y: 0 }, 0],
    ["negative real length", { x: 100, y: 0 }, -2],
    ["NaN real length", { x: 100, y: 0 }, Number.NaN],
    ["infinite real length", { x: 100, y: 0 }, Number.POSITIVE_INFINITY],
    ["NaN x coordinate", { x: Number.NaN, y: 100 }, 10],
    ["infinite y coordinate", { x: 100, y: Number.NEGATIVE_INFINITY }, 10],
    ["overflowing pixel length", { x: Number.MAX_VALUE, y: Number.MAX_VALUE }, 10],
    ["overflowing scale", { x: 100, y: 0 }, Number.MIN_VALUE],
    ["underflowing scale", { x: Number.MIN_VALUE, y: 0 }, Number.MAX_VALUE],
  ] as const)("rejects invalid calibration with %s (#4169)", (_scenario, point, realLength) => {
    const calibrate = () => calibrateScaleFromReference({ x: 0, y: 0 }, point, realLength, "cm");
    expect(calibrate).toThrow(VellumError);
    expect(calibrate).toThrow(expect.objectContaining({ code: "INVALID_MEASUREMENT_CALIBRATION" }));
  });

  it("allows a genuine one-pixel-per-unit calibration (#4169)", () => {
    expect(calibrateScaleFromReference({ x: -3, y: -4 }, { x: 0, y: 0 }, 5, "cm")).toEqual({
      pixelsPerUnit: 1,
      unit: "cm",
    });
  });

  it("formats values and round-trips JSON + XFDF serialization", () => {
    const items: MeasurementItem[] = [
      {
        id: "m-1",
        pageIndex: 0,
        kind: "area",
        points: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 100, y: 100 },
          { x: 0, y: 100 },
        ],
        scale,
      },
    ];

    expect(formatMeasurement(items[0])).toBe("100.00 mm²");
    const roundtripped = importMeasurementsJson(exportMeasurementsJson(items));
    expect(roundtripped).toEqual(items);

    const xfdf = exportMeasurementsXfdf(items);
    expect(xfdf).toContain('subject="measurement:area"');
    expect(xfdf).toContain('unit="mm"');
    expect(xfdf).toContain("100.00 mm²");
  });

  it("filters out invalid JSON items missing scale so formatMeasurement never throws (#240)", () => {
    const json = JSON.stringify({
      version: 1,
      measurements: [
        {
          id: "bad-no-scale",
          kind: "distance",
          pageIndex: 0,
          points: [
            { x: 0, y: 0 },
            { x: 1, y: 1 },
          ],
        },
        {
          id: "bad-zero-scale",
          kind: "distance",
          pageIndex: 0,
          points: [
            { x: 0, y: 0 },
            { x: 1, y: 1 },
          ],
          scale: { pixelsPerUnit: 0, unit: "mm" },
        },
        {
          id: "good",
          kind: "distance",
          pageIndex: 0,
          points: [
            { x: 0, y: 0 },
            { x: 30, y: 40 },
          ],
          scale,
        },
      ],
    });
    const imported = importMeasurementsJson(json);
    expect(imported).toHaveLength(1);
    const [first] = imported;
    expect(first?.id).toBe("good");
    expect(first ? formatMeasurement(first) : "").toBe("5.00 mm");
  });

  it("rejects non-string labels and invalid point counts per measurement kind (#545)", () => {
    const json = JSON.stringify({
      version: 1,
      measurements: [
        {
          id: "num-label",
          pageIndex: 0,
          kind: "distance",
          points: [
            { x: 0, y: 0 },
            { x: 3, y: 4 },
          ],
          scale: { pixelsPerUnit: 1, unit: "mm" },
          label: 23,
        },
        {
          id: "dist-0",
          pageIndex: 0,
          kind: "distance",
          points: [],
          scale: { pixelsPerUnit: 1, unit: "mm" },
        },
        {
          id: "dist-3",
          pageIndex: 0,
          kind: "distance",
          points: [
            { x: 0, y: 0 },
            { x: 3, y: 4 },
            { x: 3, y: 10 },
          ],
          scale: { pixelsPerUnit: 1, unit: "mm" },
        },
        {
          id: "area-2",
          pageIndex: 0,
          kind: "area",
          points: [
            { x: 0, y: 0 },
            { x: 3, y: 4 },
          ],
          scale: { pixelsPerUnit: 1, unit: "mm" },
        },
        {
          id: "valid-dist",
          pageIndex: 0,
          kind: "distance",
          points: [
            { x: 0, y: 0 },
            { x: 3, y: 4 },
          ],
          scale: { pixelsPerUnit: 1, unit: "mm" },
          label: "Line A",
        },
      ],
    });
    const imported = importMeasurementsJson(json);
    expect(imported).toHaveLength(1);
    expect(imported[0]?.id).toBe("valid-dist");
    expect(formatMeasurement(imported[0])).toBe("5.00 mm");
    expect(exportMeasurementsXfdf(imported)).toContain('title="Line A"');
  });
});

describe("#4090 XFDF page heights", () => {
  const first = {
    id: "first",
    pageIndex: 0,
    kind: "distance" as const,
    points: [
      { x: 0, y: 100 },
      { x: 10, y: 100 },
    ],
    scale: { pixelsPerUnit: 1, unit: "px" as const },
  };
  const second = { ...first, id: "second", pageIndex: 1 };

  it("uses the height of each page and keeps the uniform height overload", () => {
    expect(
      exportMeasurementsXfdf(
        [second, first],
        new Map([
          [0, 792],
          [1, 842],
        ]),
      ),
    ).toMatch(/page="1".*?0\.00,742\.00;10\.00,742\.00.*?page="0".*?0\.00,692\.00;10\.00,692\.00/s);
    const uniform = exportMeasurementsXfdf([first, second], 800);
    expect(uniform.match(/<vertices>0\.00,700\.00;10\.00,700\.00<\/vertices>/g)).toHaveLength(2);
    expect(exportMeasurementsXfdf([first])).toBe(exportMeasurementsXfdf([first], 792));
  });

  it.each([undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects a missing or invalid page height (%s) in a per-page map",
    (value) => {
      const heights = new Map([[0, 792]]);
      if (value !== undefined) heights.set(1, value);
      expect(() => exportMeasurementsXfdf([first, second], heights)).toThrow(
        expect.objectContaining({ code: "ANNOTATION_FAILED", details: { pageIndex: 1 } }),
      );
    },
  );
});

describe("#4267 measurement XFDF preserves precision", () => {
  const distance = {
    id: "distance",
    pageIndex: 0,
    kind: "distance" as const,
    points: [
      { x: 0, y: 0 },
      { x: 0.004, y: 0 },
    ],
    scale: { pixelsPerUnit: 0.004, unit: "m" as const },
  };

  it("preserves a short coordinate delta and its scaled distance", () => {
    const xfdf = exportMeasurementsXfdf([distance]);
    const raw = /<vertices>([^<]*)<\/vertices>/.exec(xfdf)?.[1];
    const coordinates = raw?.split(";").map((vertex) => Number(vertex.split(",")[0]));
    expect(coordinates).toEqual([0, 0.004]);
    expect(
      (Number(coordinates?.[1]) - Number(coordinates?.[0])) / distance.scale.pixelsPerUnit,
    ).toBe(1);
    expect(xfdf).toContain('value="1.0000"');
  });

  it("preserves small distances, area and decimal coordinates", () => {
    const small = {
      ...distance,
      points: [
        { x: 0, y: 0 },
        { x: 0.00004, y: 0 },
      ],
      scale: { pixelsPerUnit: 1, unit: "m" as const },
    };
    const polygon = {
      ...small,
      kind: "area" as const,
      points: [
        { x: 0, y: 0 },
        { x: 0.00001, y: 0 },
        { x: 0, y: 0.00001 },
      ],
    };
    expect(exportMeasurementsXfdf([small])).toContain('value="0.00004"');
    const area = /value="([0-9.]+)"/.exec(exportMeasurementsXfdf([polygon]))?.[1];
    expect(Number(area)).toBe((0.00001 * 0.00001) / 2);
    const tiny = {
      ...small,
      points: [
        { x: 0, y: 0 },
        { x: -1e-7, y: 0 },
      ],
    };
    expect(exportMeasurementsXfdf([tiny])).toContain(";-0.0000001,792.00");
  });
});

it("#4268 preserves measurement attribute whitespace and XML literals when parsed", () => {
  const id = 'line\tⅢ\n&<">\r&#x9;';
  const label = 'a\tb\r\nc & "label" <end> &#xA;';
  const xfdf = exportMeasurementsXfdf([
    {
      id,
      label,
      pageIndex: 0,
      kind: "distance",
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
      ],
      scale: { unit: "px", pixelsPerUnit: 1 },
    },
  ]);
  const seen: Array<[string | undefined, string | undefined]> = [];
  const parser = new SaxesParser();
  parser.on("opentag", (tag) => {
    if (tag.name === "line") seen.push([tag.attributes.name, tag.attributes.title]);
  });
  parser.write(xfdf).close();
  expect(seen).toEqual([[id, label]]);
});

it("#4270 distinguishes small measurements from zero in labels and XFDF titles", () => {
  const origin = { x: 0, y: 0 };
  const item = {
    id: "small",
    pageIndex: 0,
    kind: "distance" as const,
    scale: { pixelsPerUnit: 1000, unit: "m" as const },
    points: [origin, { x: 1, y: 0 }],
  };
  expect(formatMeasurement(item)).toBe("0.001 m");
  expect(formatMeasurement(item, 2)).toBe("0.00 m");
  expect(formatMeasurement({ ...item, points: [origin, origin] })).toBe("0.00 m");
  expect(formatMeasurement({ ...item, kind: "perimeter" })).toBe("0.001 m");
  expect(
    formatMeasurement({
      ...item,
      kind: "area",
      points: [...item.points, { x: 0, y: 1 }],
    }),
  ).toBe("5e-7 m²");
  expect(exportMeasurementsXfdf([item])).toContain('title="0.001 m"');
  expect(exportMeasurementsXfdf([{ ...item, label: "Reference" }])).toContain('title="Reference"');
});
