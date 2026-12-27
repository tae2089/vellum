/**
 * Reads a quoted header parameter value whose opening quote is at `pos` in O(n).
 * Only `\"` and `\\` are unescaped: some mailers write raw Windows paths such as
 * `filename="C:\docs\a.txt"`, whose backslashes must survive (#2540).
 */
export function readQuotedString(
  s: string,
  pos: number,
  onStep?: () => void,
): { value: string; next: number } {
  let value = "";
  let i = pos + 1;
  let runStart = i;
  while (i < s.length && s.charCodeAt(i) !== 34) {
    onStep?.();
    const following = s.charCodeAt(i + 1);
    if (s.charCodeAt(i) === 92 && (following === 34 || following === 92)) {
      value += s.slice(runStart, i);
      runStart = i + 1;
      i += 2;
      continue;
    }
    i += 1;
  }
  value += s.slice(runStart, i);
  return { value, next: Math.min(i + 1, s.length) };
}
