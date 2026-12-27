// Omission and an explicit empty allowlist have different meanings.
export function readOptionList(value: string | null): string[] | undefined {
  return value === null
    ? undefined
    : value
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);
}
