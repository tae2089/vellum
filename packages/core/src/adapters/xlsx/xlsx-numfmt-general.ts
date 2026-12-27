import { roundDecimalHalfUp } from "./xlsx-numfmt-round.js";

const MAX_WIDTH = 11;

function trimZeros(text: string): string {
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}

function fixed(value: number, decimals: number): string {
  const [int, frac] = roundDecimalHalfUp(value, decimals);
  return trimZeros(frac ? `${int}.${frac}` : int);
}

function scientific(value: number): string {
  const [mantissa = "0", power = "0"] = value.toExponential(5).split("e");
  const exponent = Number(power);
  const digits = String(Math.abs(exponent)).padStart(2, "0");
  return `${trimZeros(mantissa)}E${exponent < 0 ? "-" : "+"}${digits}`;
}

function formatMagnitude(value: number): string {
  if (value === 0) return "0";
  const exponent = Number(value.toExponential(14).split("e")[1]);
  if (exponent >= MAX_WIDTH) return scientific(value);
  if (exponent < -4) {
    // Short decimals stay plain down to 1E-06; #2402 fixed 1E-07 as the first exponent.
    const exact = exponent >= -6 ? fixed(value, 12) : "";
    return exact && exact.length <= MAX_WIDTH ? exact : scientific(value);
  }
  // The decimal point takes one of the eleven characters.
  const text = fixed(value, Math.max(0, MAX_WIDTH - 2 - Math.max(0, exponent)));
  return text.length > MAX_WIDTH ? scientific(value) : text;
}

/**
 * Displays a number the way Excel's General format does: at most eleven characters
 * besides the sign, switching to `1.23457E+11` when the number does not fit (#2496).
 */
export function formatGeneralNumber(value: number): string {
  if (!Number.isFinite(value)) return "";
  return `${value < 0 ? "-" : ""}${formatMagnitude(Math.abs(value))}`;
}
