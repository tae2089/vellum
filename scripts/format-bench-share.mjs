import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function failureStatus(result) {
  if (result.invalidSearch) return "invalid_search";
  return result.unavailable ? "unavailable" : null;
}

/**
 * Formats benchmark results into a privacy-safe shareable object containing only
 * scenario IDs, metric names, units, numeric values, and pass/fail status (#992).
 * Strips file paths, filenames, document contents, and raw error strings.
 */
export function formatShareableBenchReport(rawReport) {
  const entries = [];
  for (const r of rawReport.results ?? []) {
    const scenario = String(r.browser ?? "unknown");
    const status = failureStatus(r);
    if (status) {
      entries.push({ scenario, metric: "status", unit: "flag", value: 0, status });
      continue;
    }
    if (r.pdf500) {
      const hasMaximum = typeof r.pdf500.jumpMaxMs === "number";
      entries.push(
        {
          scenario,
          metric: "pdf500_ttfp",
          unit: "ms",
          value: Number(r.pdf500.ttfpMs),
          status: "ok",
        },
        {
          scenario,
          metric: hasMaximum ? "pdf500_jump_max" : "pdf500_jump_p95",
          unit: "ms",
          value: Number(hasMaximum ? r.pdf500.jumpMaxMs : r.pdf500.jumpP95Ms),
          status: "ok",
        },
        {
          scenario,
          metric: "pdf500_plain_search",
          unit: "ms",
          value: Number(r.pdf500.plainMs),
          status: "ok",
        },
      );
    }
    if (r.highRes) {
      entries.push({
        scenario,
        metric: "highres_local_ttfp",
        unit: "ms",
        value: Number(r.highRes.localTtfpMs),
        status: "ok",
      });
    }
  }
  return { schemaVersion: 1, entries };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2]) {
  const raw = JSON.parse(readFileSync(process.argv[2], "utf8"));
  console.log(JSON.stringify(formatShareableBenchReport(raw), null, 2));
}
