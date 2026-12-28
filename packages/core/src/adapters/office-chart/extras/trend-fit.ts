export interface TrendModel {
  type: "linear" | "exp" | "log" | "poly" | "power" | "movingAvg";
  /** Polynomial degree. */
  order: number;
  /** Moving average window. */
  period: number;
  intercept?: number;
}

type Point = readonly [x: number, y: number];

/** Swaps the row with the largest entry of a column into place; false when the column is empty. */
function pivotRow(matrix: number[][], col: number): number[] | undefined {
  let best = col;
  for (let row = col + 1; row < matrix.length; row++) {
    if (Math.abs(matrix[row]?.[col] ?? 0) > Math.abs(matrix[best]?.[col] ?? 0)) best = row;
  }
  const pivot = matrix[best];
  const current = matrix[col];
  if (!pivot || !current || Math.abs(pivot[col] ?? 0) < 1e-12) return undefined;
  matrix[col] = pivot;
  matrix[best] = current;
  return pivot;
}

function eliminate(target: number[], pivot: number[], col: number): void {
  const factor = (target[col] ?? 0) / (pivot[col] ?? 1);
  for (let k = col; k < target.length; k++) target[k] = (target[k] ?? 0) - factor * (pivot[k] ?? 0);
}

/** Solves the normal equations by Gaussian elimination; undefined when they are singular. */
function solve(matrix: number[][]): number[] | undefined {
  const n = matrix.length;
  for (let col = 0; col < n; col++) {
    const pivot = pivotRow(matrix, col);
    if (!pivot) return undefined;
    for (const row of matrix) if (row !== pivot) eliminate(row, pivot, col);
  }
  return matrix.map((row, i) => (row[n] ?? 0) / (row[i] ?? 1));
}

/** Least squares over the given powers of x. */
function leastSquares(points: readonly Point[], powers: readonly number[]): number[] | undefined {
  const matrix = powers.map((a) => [
    ...powers.map((b) => points.reduce((sum, [x]) => sum + x ** (a + b), 0)),
    points.reduce((sum, [x, y]) => sum + y * x ** a, 0),
  ]);
  return solve(matrix);
}

function polynomial(points: readonly Point[], order: number, intercept?: number) {
  const degree = Math.max(1, Math.min(order, 6, points.length - 1));
  const fixed = intercept ?? 0;
  const powers = Array.from({ length: degree + 1 }, (_, i) => i).slice(
    intercept === undefined ? 0 : 1,
  );
  const shifted = points.map(([x, y]) => [x, y - fixed] as const);
  const factors = leastSquares(shifted, powers);
  if (!factors) return undefined;
  const coefficients = Array.from({ length: degree + 1 }, (_, p) =>
    p === 0 && intercept !== undefined ? fixed : (factors[powers.indexOf(p)] ?? 0),
  );
  const at = (x: number) => coefficients.reduce((sum, c, p) => sum + c * x ** p, 0);
  return { at, coefficients, judged: { points, at } };
}

/** exp and power are straight lines on a logarithmic value axis; log on a logarithmic x. */
function logarithmic(points: readonly Point[], type: TrendModel["type"]) {
  const logX = type === "log" || type === "power";
  const logY = type === "exp" || type === "power";
  if (points.some(([x, y]) => (logX && x <= 0) || (logY && y <= 0))) return undefined;
  const mapped = points.map(([x, y]) => [logX ? Math.log(x) : x, logY ? Math.log(y) : y] as const);
  const line = polynomial(mapped, 1);
  if (!line) return undefined;
  const at = (x: number) => {
    const y = line.at(logX ? Math.log(x) : x);
    return logY ? Math.exp(y) : y;
  };
  return { at, coefficients: line.coefficients, judged: { points: mapped, at: line.at } };
}

const short = (value: number) => String(Number(value.toPrecision(4)));
const signed = (value: number) => `${value < 0 ? "-" : "+"} ${short(Math.abs(value))}`;

function equationOf(model: TrendModel, c: readonly number[]): string {
  const [b = 0, a = 0] = c;
  if (model.type === "exp") return `y = ${short(Math.exp(b))}e^(${short(a)}x)`;
  if (model.type === "power") return `y = ${short(Math.exp(b))}x^${short(a)}`;
  if (model.type === "log") return `y = ${short(a)}ln(x) ${signed(b)}`;
  const names = ["", "x", "x²", "x³", "x⁴", "x⁵", "x⁶"];
  const terms = c
    .map((value, p) => ({ value, p }))
    .reverse()
    .map(({ value, p }, i) => `${i ? signed(value) : short(value)}${names[p] ?? ""}`);
  return `y = ${terms.join(" ")}`;
}

/** 1 minus the unexplained share of the spread; logarithmic fits are judged as fitted. */
function determination(points: readonly Point[], at: (x: number) => number): number {
  const mean = points.reduce((sum, [, y]) => sum + y, 0) / points.length;
  const total = points.reduce((sum, [, y]) => sum + (y - mean) ** 2, 0);
  const left = points.reduce((sum, [x, y]) => sum + (y - at(x)) ** 2, 0);
  return total > 0 ? 1 - left / total : 1;
}

function fit(model: TrendModel, points: readonly Point[]) {
  if (model.type === "linear" || model.type === "poly")
    return polynomial(points, model.type === "poly" ? model.order : 1, model.intercept);
  return logarithmic(points, model.type);
}

/** The equation and R² of a fitted trendline, as its label shows them (#3730). */
export function trendSummary(
  model: TrendModel,
  points: readonly Point[],
): { equation: string; r2: string } | undefined {
  if (points.length < 2 || model.type === "movingAvg") return undefined;
  const curve = fit(model, points);
  if (!curve) return undefined;
  const r2 = determination(curve.judged.points, curve.judged.at);
  return { equation: equationOf(model, curve.coefficients), r2: `R² = ${short(r2)}` };
}

/**
 * The trend of `points` (one-based category, value) sampled from `from` to `to`; a moving
 * average has one point for every full window.
 */
export function trendPoints(
  model: TrendModel,
  points: readonly Point[],
  from: number,
  to: number,
): Point[] {
  if (points.length < 2) return [];
  if (model.type === "movingAvg") {
    const size = Math.max(2, model.period);
    return points.slice(size - 1).map(([x], i) => {
      const window = points.slice(i, i + size);
      return [x, window.reduce((sum, [, y]) => sum + y, 0) / size] as const;
    });
  }
  const curve = fit(model, points)?.at;
  if (!curve) return [];
  const steps = model.type === "linear" ? 1 : 64;
  return Array.from({ length: steps + 1 }, (_, i) => {
    const x = from + ((to - from) * i) / steps;
    return [x, curve(x)] as const;
  }).filter(([, y]) => Number.isFinite(y));
}
