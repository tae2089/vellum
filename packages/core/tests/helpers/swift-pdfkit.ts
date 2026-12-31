import { execFileSync } from "node:child_process";
import { beforeAll } from "vitest";

/** The first `swift` run on a machine compiles PDFKit's module cache, which can take over 30 s. */
const SWIFT_COLD_START_TIMEOUT_MS = 180_000;

let available: boolean | undefined;

/** Whether `swift` can import PDFKit here (macOS only). The probe runs once per test file. */
export function hasSwiftPdfKit(): boolean {
  if (available !== undefined) return available;
  try {
    execFileSync("swift", ["-e", 'import PDFKit; print("ok")'], { stdio: "ignore" });
    available = true;
  } catch {
    available = false;
  }
  return available;
}

/** Runs the cold start in a hook, so it does not count against a test's own timeout. */
export function warmUpSwiftPdfKit(): void {
  beforeAll(() => {
    hasSwiftPdfKit();
  }, SWIFT_COLD_START_TIMEOUT_MS);
}
