import type {
  XlsxCellBorders,
  XlsxTableElementFormat,
  XlsxTableStyleElements,
} from "../xlsx-types.js";

type Family = "light" | "medium" | "dark";
type Tone = readonly [slot: number, tint?: number];
type Band = readonly [
  fill: Tone | null,
  color: Tone | null,
  bold: 0 | 1,
  rules: readonly (readonly [edges: string, weight: string, shade: Tone])[],
];
type Recipe = Partial<Record<keyof XlsxTableStyleElements, Band>>;

// Neutral and accent variants of each group of seven Excel PivotStyle presets.
// A slot of -1 denotes the current accent; border codes use each edge's initial.
const recipes = {
  light: [
    [
      {
        wholeTable: [null, [1], 0, [["h", "thin", [0, -0.15]]]],
        firstColumnStripe: [[0, -0.15], null, 0, [["lrtbvh", "thin", [0, -0.35]]]],
        firstRowStripe: [[0, -0.15], null, 0, [["tb", "thin", [0, -0.35]]]],
        firstSubtotalRow: [null, [1], 1, []],
        secondSubtotalRow: [null, [1, 0.5], 1, []],
      },
      {
        wholeTable: [null, [1], 0, [["h", "thin", [-1, 0.8]]]],
        firstColumnStripe: [[-1, 0.8], null, 0, [["lrtbvh", "thin", [-1, 0.6]]]],
        firstRowStripe: [[-1, 0.8], null, 0, [["tb", "thin", [-1, 0.6]]]],
        firstSubtotalRow: [null, [1], 1, []],
        secondSubtotalRow: [null, [-1], 0, []],
      },
    ],
    [
      {
        wholeTable: [null, [1], 0, [["h", "thin", [0, -0.15]]]],
        firstColumnStripe: [null, null, 0, [["lrtb", "thin", [0, -0.45]]]],
        firstRowStripe: [null, null, 0, [["lrtb", "thin", [0, -0.35]]]],
        firstSubtotalRow: [[0, -0.15], [1], 1, [["tb", "thin", [0, -0.35]]]],
        secondSubtotalRow: [null, [1], 1, []],
      },
      {
        wholeTable: [null, [-1, -0.25], 0, [["h", "thin", [-1, 0.8]]]],
        firstColumnStripe: [null, null, 0, [["lrtb", "thin", [-1]]]],
        firstRowStripe: [null, null, 0, [["lrtb", "thin", [-1, 0.6]]]],
        firstSubtotalRow: [[-1, 0.8], [1], 1, [["tb", "thin", [-1, 0.6]]]],
        secondSubtotalRow: [null, [1], 1, []],
      },
    ],
    [
      {
        firstColumnStripe: [[0, -0.15], null, 0, [["lr", "thin", [0, -0.25]]]],
        firstRowStripe: [[0, -0.15], null, 0, []],
        firstSubtotalColumn: [[0, -0.15], null, 0, []],
        firstSubtotalRow: [null, [1], 1, [["tb", "thin", [1, 0.5]]]],
        secondSubtotalRow: [null, [1], 1, []],
      },
      {
        firstColumnStripe: [[0, -0.15], null, 0, [["lr", "thin", [0, -0.25]]]],
        firstRowStripe: [[0, -0.15], null, 0, []],
        firstSubtotalColumn: [[0, -0.15], null, 0, []],
        firstSubtotalRow: [null, [1], 1, [["tb", "thin", [-1]]]],
        secondSubtotalRow: [null, [1], 1, []],
      },
    ],
    [
      {
        wholeTable: [null, [1], 0, [["lrtbv", "thin", [1, 0.5]]]],
        firstColumnStripe: [[0, -0.15], null, 0, []],
        firstRowStripe: [[0, -0.15], null, 0, [["tb", "thin", [1, 0.5]]]],
        firstSubtotalColumn: [null, [1], 1, [["lr", "thin", [0, -0.35]]]],
        firstSubtotalRow: [null, [1], 1, []],
        secondSubtotalRow: [null, [1], 1, []],
      },
      {
        wholeTable: [null, [-1, -0.25], 0, [["lrtbv", "thin", [-1]]]],
        firstColumnStripe: [[-1, 0.8], null, 0, []],
        firstRowStripe: [[-1, 0.8], null, 0, [["tb", "thin", [1, 0.5]]]],
        firstSubtotalColumn: [null, [-1, -0.25], 0, []],
        firstSubtotalRow: [null, [-1, -0.25], 0, []],
        secondSubtotalRow: [null, [-1, -0.25], 0, []],
      },
    ],
  ],
  medium: [
    [
      {
        wholeTable: [null, [1], 0, [["h", "thin", [0, -0.15]]]],
        firstColumnStripe: [null, null, 0, [["lr", "thin", [1, 0.5]]]],
        firstRowStripe: [null, null, 0, [["tbh", "thin", [1, 0.5]]]],
        firstSubtotalRow: [[0, -0.35], [0], 1, []],
        secondSubtotalRow: [[0, -0.15], [1], 1, []],
      },
      {
        wholeTable: [null, [1], 0, [["h", "thin", [-1, 0.8]]]],
        firstColumnStripe: [null, null, 0, [["lr", "thin", [-1, -0.25]]]],
        firstRowStripe: [null, null, 0, [["tbh", "thin", [-1, -0.25]]]],
        firstSubtotalRow: [[-1, 0.4], [0], 1, []],
        secondSubtotalRow: [[0, -0.15], [1], 1, []],
      },
    ],
    [
      {
        wholeTable: [null, [1], 0, []],
        firstColumnStripe: [null, null, 0, [["lr", "medium", [0, -0.15]]]],
        firstRowStripe: [null, null, 0, [["tbh", "thin", [0, -0.25]]]],
        firstSubtotalColumn: [null, [1], 1, [["lrtb", "medium", [0, -0.25]]]],
        firstSubtotalRow: [[0, -0.25], [1], 1, []],
        secondSubtotalRow: [null, [1], 1, []],
      },
      {
        wholeTable: [null, [1], 0, []],
        firstColumnStripe: [null, null, 0, [["lr", "thin", [-1, 0.4]]]],
        firstRowStripe: [null, null, 0, [["tbh", "thin", [-1, 0.4]]]],
        firstSubtotalColumn: [null, [1], 1, [["lrtb", "medium", [-1, 0.6]]]],
        firstSubtotalRow: [[-1, 0.6], [1], 1, []],
        secondSubtotalRow: [null, [1], 1, []],
      },
    ],
    [
      {
        wholeTable: [[0, -0.05], [1], 0, [["lrv", "thin", [0, -0.15]]]],
        firstColumnStripe: [[0, -0.15], null, 0, [["lr", "thin", [0, -0.25]]]],
        firstRowStripe: [[0, -0.15], null, 0, [["tb", "thin", [0, -0.25]]]],
        firstSubtotalColumn: [[0, -0.25], [1], 0, [["lrt", "thin", [0, -0.35]]]],
        firstSubtotalRow: [null, [1], 1, [["b", "thin", [0, -0.25]]]],
        secondSubtotalRow: [null, [1, 0.5], 1, []],
      },
      {
        wholeTable: [[-1, 0.8], [1], 0, [["lrv", "thin", [-1, 0.6]]]],
        firstColumnStripe: [[-1, 0.8], null, 0, [["lr", "thin", [-1, 0.6]]]],
        firstRowStripe: [[-1, 0.8], null, 0, [["tb", "thin", [-1, 0.6]]]],
        firstSubtotalColumn: [[-1, 0.6], [1], 0, [["lrt", "thin", [-1, 0.4]]]],
        firstSubtotalRow: [null, [1], 1, [["b", "thin", [-1, 0.6]]]],
        secondSubtotalRow: [null, [1, 0.5], 1, []],
      },
    ],
    [
      {
        wholeTable: [[0, -0.15], [1, 0.5], 0, [["v", "thin", [0]]]],
        secondColumnStripe: [[0, -0.25], null, 0, []],
        secondRowStripe: [[0, -0.25], null, 0, []],
        firstSubtotalRow: [null, [1], 1, []],
        secondSubtotalRow: [null, [1], 1, []],
      },
      {
        wholeTable: [[-1, 0.8], [-1, -0.25], 0, [["v", "thin", [0]]]],
        secondColumnStripe: [[-1, 0.6], null, 0, []],
        secondRowStripe: [[-1, 0.6], null, 0, []],
        firstSubtotalRow: [null, [1], 1, []],
        secondSubtotalRow: [null, [1], 1, []],
      },
    ],
  ],
  dark: [
    [
      {
        wholeTable: [[0, -0.25], [1], 0, [["h", "thin", [0, -0.15]]]],
        secondColumnStripe: [null, null, 0, [["lr", "thin", [0, -0.15]]]],
        secondRowStripe: [[0, -0.35], null, 0, []],
        firstSubtotalRow: [null, [1], 1, [["b", "thin", [0, -0.35]]]],
      },
      {
        wholeTable: [[-1, 0.6], [1], 0, [["h", "thin", [-1, 0.8]]]],
        secondColumnStripe: [null, null, 0, [["lr", "thin", [-1, 0.8]]]],
        secondRowStripe: [[-1, 0.4], null, 0, []],
        firstSubtotalRow: [null, [1], 1, [["b", "thin", [-1, 0.8]]]],
      },
    ],
    [
      {
        wholeTable: [[0, -0.15], [1], 0, [["lrtb", "medium", [1, 0.5]]]],
        firstColumnStripe: [null, null, 0, [["lr", "thin", [0, -0.45]]]],
        secondColumnStripe: [null, null, 0, [["lr", "thin", [0, -0.45]]]],
        secondRowStripe: [null, null, 0, [["tb", "thin", [0, -0.25]]]],
        firstSubtotalRow: [[0, -0.25], [1], 1, []],
      },
      {
        wholeTable: [[-1, 0.8], [1], 0, [["lrtb", "medium", [1, 0.5]]]],
        firstColumnStripe: [null, null, 0, [["lr", "thin", [-1, 0.4]]]],
        secondColumnStripe: [null, null, 0, [["lr", "thin", [-1, 0.4]]]],
        secondRowStripe: [null, null, 0, [["tb", "thin", [-1, 0.6]]]],
        firstSubtotalRow: [[-1, 0.6], [1], 1, []],
      },
    ],
    [
      {
        wholeTable: [[0, -0.45], [0, -0.15], 0, []],
        firstColumnStripe: [null, null, 0, [["lr", "thin", [0, -0.25]]]],
        firstRowStripe: [null, null, 0, [["tb", "thin", [0, -0.35]]]],
        firstSubtotalColumn: [[1, 0.5], null, 0, [["lrtb", "thin", [0, -0.35]]]],
        firstSubtotalRow: [null, [0], 1, []],
      },
      {
        wholeTable: [[-1], [-1, 0.8], 0, []],
        firstColumnStripe: [null, null, 0, [["lr", "thin", [-1, 0.4]]]],
        firstRowStripe: [null, null, 0, [["tb", "thin", [-1, 0.4]]]],
        firstSubtotalColumn: [[-1, -0.25], null, 0, [["lrtb", "thin", [-1, 0.4]]]],
        firstSubtotalRow: [null, [0], 1, []],
      },
    ],
    [
      {
        wholeTable: [[0, -0.5], [0, -0.15], 0, [["v", "thin", [0]]]],
        secondColumnStripe: [[0, -0.45], null, 0, []],
        secondRowStripe: [[0, -0.45], null, 0, []],
        firstSubtotalRow: [null, [0, -0.15], 1, []],
        secondSubtotalRow: [null, [1], 1, []],
      },
      {
        wholeTable: [[-1], [-1, 0.8], 0, [["v", "thin", [0]]]],
        secondColumnStripe: [[-1, 0.4], null, 0, []],
        secondRowStripe: [[-1, 0.4], null, 0, []],
        firstSubtotalRow: [null, [-1, 0.8], 0, []],
        secondSubtotalRow: [null, [0], 1, []],
      },
    ],
  ],
} as const satisfies Record<Family, readonly (readonly [Recipe, Recipe])[]>;

const sideNames = {
  l: "left",
  r: "right",
  t: "top",
  b: "bottom",
  v: "vertical",
  h: "horizontal",
} as const;

function readBand(band: Band, paint: (tone: Tone) => string): XlsxTableElementFormat {
  const [fill, color, bold, rules] = band;
  const borders: XlsxCellBorders = {};
  for (const [edges, style, tone] of rules) {
    const side = { style, color: paint(tone) };
    for (const edge of edges) {
      const name = sideNames[edge as keyof typeof sideNames];
      if (name) borders[name] = side;
    }
  }
  return {
    ...(fill ? { fill: paint(fill) } : {}),
    ...(color ? { color: paint(color) } : {}),
    ...(bold ? { bold: true } : {}),
    borders,
  };
}

export function resolvePivotBody(
  family: Family,
  group: number,
  shade: number,
  paint: (slot: number, tint?: number) => string,
): XlsxTableStyleElements {
  const recipe: Recipe | undefined = recipes[family][group]?.[shade === 0 ? 0 : 1];
  if (!recipe) return {};
  const color = ([slot, tint]: Tone) => paint(slot === -1 ? shade + 3 : slot, tint);
  const elements: XlsxTableStyleElements = {};
  for (const [key, band] of Object.entries(recipe)) {
    elements[key as keyof XlsxTableStyleElements] = readBand(band, color);
  }
  if (family === "light" && group === 0 && shade > 1 && elements.secondSubtotalRow)
    elements.secondSubtotalRow.bold = true;
  return elements;
}
