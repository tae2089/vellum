function expandPlainDecimal(absVal: number): { intDigits: string; fracDigits: string } {
  const raw = absVal
    .toPrecision(15)
    .replace(/(\.\d*?)0+(?=[eE]|$)/, "$1")
    .replace(/\.(?=[eE]|$)/, "");
  const expMatch = /^(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(raw);
  if (!expMatch) {
    const [intPart = "0", fracPart = ""] = raw.split(".");
    return { intDigits: intPart, fracDigits: fracPart };
  }
  const digits = `${expMatch[1] ?? "0"}${expMatch[2] ?? ""}`;
  const shift = (expMatch[1] ?? "0").length + Number.parseInt(expMatch[3] ?? "0", 10);
  if (shift <= 0) {
    return { intDigits: "0", fracDigits: `${"0".repeat(-shift)}${digits}` };
  }
  if (shift >= digits.length) {
    return { intDigits: `${digits}${"0".repeat(shift - digits.length)}`, fracDigits: "" };
  }
  return { intDigits: digits.slice(0, shift), fracDigits: digits.slice(shift) };
}

/** Rounds half up on the 15 significant digits Excel keeps, as `[integer, fraction]` digits. */
export function roundDecimalHalfUp(absVal: number, maxDecimals: number): [string, string] {
  if (absVal === 0) return ["0", maxDecimals > 0 ? "0".repeat(maxDecimals) : ""];
  const { intDigits, fracDigits } = expandPlainDecimal(absVal);
  const paddedFrac = fracDigits.padEnd(maxDecimals + 1, "0");
  const all = (intDigits + paddedFrac.slice(0, maxDecimals)).split("");
  const roundDigit = Number(paddedFrac[maxDecimals] ?? "0");
  if (roundDigit >= 5) {
    let carry = 1;
    for (let i = all.length - 1; i >= 0 && carry > 0; i--) {
      const sum = Number(all[i] ?? "0") + carry;
      all[i] = String(sum % 10);
      carry = sum >= 10 ? 1 : 0;
    }
    if (carry > 0) all.unshift("1");
  }
  const splitIdx = all.length - maxDecimals;
  const outInt =
    all
      .slice(0, splitIdx)
      .join("")
      .replace(/^0+(?=\d)/, "") || "0";
  return [outInt, maxDecimals > 0 ? all.slice(splitIdx).join("") : ""];
}
