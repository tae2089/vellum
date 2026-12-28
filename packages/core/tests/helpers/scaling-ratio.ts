const BATCH = 5;
const MIN_ROUNDS = 5;
const MAX_ROUNDS = 40;

/** Processor time, not wall time: waiting for a turn on a busy machine does not count. */
function batchMs(fn: () => void): number {
  const start = process.cpuUsage();
  for (let i = 0; i < BATCH; i++) fn();
  const { user, system } = process.cpuUsage(start);
  return (user + system) / 1000;
}

/**
 * How many times longer work takes when its input doubles: 2 when it is linear, 4 when it is
 * quadratic. `large` must do four times the input of `small`, which keeps the two further apart
 * than one doubling would. They are timed in turn, and the fastest batch of each counts. While the result is over `limit`, more rounds are
 * timed, because noise only adds time. `largeMs` is the fastest batch of five.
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
    ratio = Math.sqrt(fastestLarge / Math.max(fastestSmall, floorMs));
    if (round >= MIN_ROUNDS && ratio < limit) break;
  }
  return { ratio, largeMs: fastestLarge };
}
