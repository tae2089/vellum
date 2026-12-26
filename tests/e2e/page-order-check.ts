export type PageObservation = {
  marker: string;
  /** Unrotated page dimensions in PDF points. */
  width: number;
  height: number;
  rotation: number;
};

type PageVerdict = {
  page: number;
  status: "match" | "missing" | "duplicate" | "unexpected" | "order" | "geometry";
};

function sameGeometry(expected: PageObservation, actual: PageObservation) {
  return (
    Number.isInteger(actual.width) &&
    Number.isInteger(actual.height) &&
    Number.isInteger(actual.rotation) &&
    actual.width === expected.width &&
    actual.height === expected.height &&
    actual.rotation === expected.rotation
  );
}

/**
 * Each synthetic source page has a unique marker. Report actual pages in
 * reading order, then missing pages by their expected positions. A duplicate
 * can displace a missing page even when both documents have the same length.
 */
export function checkPageOrder(
  expected: readonly PageObservation[],
  actual: readonly PageObservation[],
): PageVerdict[] {
  const positions = new Map<string, number>();
  for (const [index, { marker }] of expected.entries()) {
    if (marker.trim() && !positions.has(marker)) positions.set(marker, index);
  }

  const seen = new Set<number>();
  const verdicts = actual.map((observation, index): PageVerdict => {
    const page = index + 1;
    const source = positions.get(observation.marker);
    if (source === undefined) return { page, status: "unexpected" };
    if (seen.has(source)) return { page, status: "duplicate" };
    seen.add(source);
    if (source !== index) return { page, status: "order" };
    return { page, status: sameGeometry(expected[source], observation) ? "match" : "geometry" };
  });
  for (const index of expected.keys()) {
    if (!seen.has(index)) verdicts.push({ page: index + 1, status: "missing" });
  }

  // Avoid a vacuous pass if both observations were empty.
  return verdicts.length ? verdicts : [{ page: 1, status: "missing" }];
}
