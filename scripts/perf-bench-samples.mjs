export function summarizePageJumps(samples) {
  const durations = samples.map(({ elapsedMs }) => elapsedMs);
  const count = durations.length;
  return {
    jumpSamples: samples,
    jumpSampleCount: count,
    jumpAvgMs: count ? Math.round(durations.reduce((sum, ms) => sum + ms, 0) / count) : null,
    jumpMaxMs: count ? Math.max(...durations) : null,
    jumpPreparation: {
      freshBrowserContext: true,
      initialPageRendered: true,
      warmupJumps: 0,
    },
  };
}
