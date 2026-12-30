/** PDF content operands are decimal numbers, with no exponent notation. */
export function pdfDecimal(value: number): string {
  const [coefficient, exponent] = String(Math.abs(value)).split("e");
  if (exponent === undefined) return String(value);
  const [integer, fraction = ""] = coefficient.split(".");
  const digits = integer + fraction;
  const point = integer.length + Number(exponent);
  const sign = value < 0 ? "-" : "";
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits.padEnd(point, "0")}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}
