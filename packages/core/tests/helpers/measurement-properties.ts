import * as fc from "fast-check";

export const measurementPropertyOptions = { numRuns: 256, seed: 4310 };

function quoteShellArg(value: string): string {
  return `'${value.replaceAll("'", "'\"'\"'")}'`;
}

export function measurementPropertyFailure(
  details: fc.RunDetails<unknown[]>,
  testFile: string,
  testName: string,
): string {
  const path = details.counterexamplePath ?? "";
  const replay = [
    `VELLUM_MEASUREMENT_SHRINK_PATH=${quoteShellArg(path)}`,
    "pnpm exec vitest run",
    quoteShellArg(testFile),
    "-t",
    quoteShellArg(testName),
  ].join(" ");
  return [
    `Measurement property failed with seed ${details.seed} after ${details.numRuns} runs.`,
    `Counterexample after ${details.numShrinks} shrinks: ${fc.stringify(details.counterexample)}`,
    `Reproduce: ${replay}`,
  ].join("\n");
}

export function assertMeasurementProperty<Ts extends unknown[]>(
  property: fc.IProperty<Ts>,
  testFile: string,
  testName: string,
): void {
  const path = process.env.VELLUM_MEASUREMENT_SHRINK_PATH;
  const details = fc.check(property, { ...measurementPropertyOptions, path });
  if (details.failed) {
    throw new Error(measurementPropertyFailure(details, testFile, testName), {
      cause: details.errorInstance,
    });
  }
}
