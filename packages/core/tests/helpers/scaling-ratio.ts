const BATCH = 5;
const MIN_ROUNDS = 5;
const MAX_ROUNDS = 40;

function batchMs(fn: () => void): number {
  const start = performance.now();
  for (let i = 0; i < BATCH; i++) fn();
  return performance.now() - start;
}

/**
 * How much longer `large` takes than `small`, from the fastest batch of each. The two are timed in
 * turn, so a machine that gets busy halfway slows both. While the ratio is over `limit`, up to
 * `MAX_ROUNDS` rounds are timed: noise only ever adds time, so work that really scales worse stays
 * over the limit however often it is timed. `largeMs` is the fastest batch of five.
 */
export function scalingRatio(
  small: () => void,
  large: () => void,
  limit: number,
  floorMs = 1,
): { ratio: number; largeMs: number } {
  small(); // warm up JIT
  large();
  let fastestSmall = Number.POSITIVE_INFINITY;
  let fastestLarge = Number.POSITIVE_INFINITY;
  let ratio = Number.POSITIVE_INFINITY;
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    fastestSmall = Math.min(fastestSmall, batchMs(small));
    fastestLarge = Math.min(fastestLarge, batchMs(large));
    ratio = fastestLarge / Math.max(fastestSmall, floorMs);
    if (round >= MIN_ROUNDS && ratio < limit) break;
  }
  return { ratio, largeMs: fastestLarge };
}
