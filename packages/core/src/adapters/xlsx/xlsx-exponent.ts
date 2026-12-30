// Keep the decimal digits as text. Scaling by 10 ** exponent would underflow
// for subnormal values and introduce rounding error at decade boundaries.
export function formatScientific(value: number, mask: string, decimals: number, power: number) {
  const [, integer = "0", sign = "+", zeros = "00"] =
    /([0#?]+)(?:\.[0#?]+)?e([+-])(0+)/i.exec(mask) ?? [];
  const step = integer.length;
  const shift = value === 0 ? 0 : power;
  const exponent = Number(value.toExponential().split("e")[1]) + shift;
  const group = Math.floor(exponent / step) * step;
  const precision = Math.min(100, decimals + exponent - group);
  const [rounded, roundedPower] = value.toExponential(precision).split("e");
  const scaledPower = Number(roundedPower) + shift;
  const finalExponent = Math.floor(scaledPower / step) * step;
  const places = scaledPower - finalExponent + 1;
  const digits = rounded.replace(".", "").padEnd(places + decimals, "0");
  const whole = digits.slice(0, places);
  const fraction = decimals ? `.${digits.slice(places, places + decimals)}` : "";
  const prefix = finalExponent < 0 ? "-" : sign === "+" ? "+" : "";
  return `${whole + fraction}E${prefix}${String(Math.abs(finalExponent)).padStart(zeros.length, "0")}`;
}

export function generalNumber(value: number) {
  if (!Number.isFinite(value)) return "";
  return String(Number(value.toPrecision(15))).replace(
    /e([+-])(\d+)$/,
    (_, sign, digits) => `E${sign}${digits.padStart(2, "0")}`,
  );
}
