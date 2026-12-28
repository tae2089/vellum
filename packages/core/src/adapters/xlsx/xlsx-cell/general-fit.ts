import { roundDecimalHalfUp } from "../xlsx-numfmt-round.js";
import type { XlsxCell } from "../xlsx-types.js";
import type { XlsxFill } from "./fill-char.js";

/** A number shown with the General format may be shortened to fit its column (#2923). */
export type XlsxDisplayCell = XlsxCell & {
  generalFormat?: true;
  /** The fill character of the cell's number format. */
  fillText?: XlsxFill;
};

const MAX_WIDTH = 11;

const trimZeros = (text: string) =>
  text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;

const significantDigits = (text: string) =>
  (text.split("E")[0] ?? "").replace(/\D/g, "").replace(/^0+/, "").length;

/** The longest plain decimal that fits, unless rounding left nothing of the number. */
function fittingDecimal(value: number, fits: (text: string) => boolean): string | undefined {
  for (let places = MAX_WIDTH - 2; places >= 0; places--) {
    const [whole, fraction] = roundDecimalHalfUp(value, places);
    const text = trimZeros(fraction ? `${whole}.${fraction}` : whole);
    if (text.length <= MAX_WIDTH && fits(text)) return text === "0" ? undefined : text;
  }
  return undefined;
}

function fittingExponent(value: number, fits: (text: string) => boolean): string | undefined {
  for (let places = 5; places >= 0; places--) {
    const [mantissa = "0", power = "0"] = value.toExponential(places).split("e");
    const exponent = Number(power);
    const digits = String(Math.abs(exponent)).padStart(2, "0");
    const text = `${trimZeros(mantissa)}E${exponent < 0 ? "-" : "+"}${digits}`;
    if (fits(text)) return text;
  }
  return undefined;
}

/**
 * Shortens a General number the way Excel does in a narrow column: round away decimals, or use
 * an exponent when that keeps more digits. `undefined` when nothing fits.
 */
export function fitGeneralNumber(
  value: number,
  fits: (text: string) => boolean,
): string | undefined {
  if (value === 0 || !Number.isFinite(value)) return undefined;
  const sign = value < 0 ? "-" : "";
  const signed = (text: string) => fits(sign + text);
  const plain = fittingDecimal(Math.abs(value), signed);
  const power = fittingExponent(Math.abs(value), signed);
  const exponentKeepsMore =
    power !== undefined && significantDigits(power) > significantDigits(plain ?? "");
  const text = exponentKeepsMore ? power : (plain ?? power);
  return text === undefined ? undefined : sign + text;
}
