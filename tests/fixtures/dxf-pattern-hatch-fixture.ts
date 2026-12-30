interface PatternLine {
  angle: number;
  base: readonly [number, number];
  offset: readonly [number, number];
  dashes?: readonly number[];
}

type DxfPair = readonly [number, string | number];
type Point = readonly [number, number];

function rectangle(from: number, to: number, flags: number): DxfPair[] {
  const corners: readonly Point[] = [
    [from, from],
    [to, from],
    [to, to],
    [from, to],
  ];
  const pairs: DxfPair[] = [
    [92, flags],
    [93, corners.length],
  ];
  for (const [i, [x, y]] of corners.entries()) {
    const end = corners[(i + 1) % corners.length];
    if (end) pairs.push([72, 1], [10, x], [20, y], [11, end[0]], [21, end[1]]);
  }
  pairs.push([97, 0]);
  return pairs;
}

export function makePatternHatchDxf(
  size: number,
  {
    hole = false,
    scale = 1,
    pattern = [],
  }: {
    hole?: boolean;
    scale?: number;
    pattern?: readonly PatternLine[];
  } = {},
): string {
  const pairs: DxfPair[] = [
    [0, "SECTION"],
    [2, "ENTITIES"],
    [0, "HATCH"],
    [8, "FILL"],
    [2, "CROSSHATCH"],
    [70, 0],
    [71, 0],
    [91, hole ? 2 : 1],
    ...rectangle(0, size, 1),
  ];
  if (hole) pairs.push(...rectangle(size / 4, (3 * size) / 4, 0));
  pairs.push([75, 0], [76, 0], [41, scale], [78, pattern.length]);
  for (const { angle, base, offset, dashes = [] } of pattern) {
    pairs.push(
      [53, angle],
      [43, base[0]],
      [44, base[1]],
      [45, offset[0]],
      [46, offset[1]],
      [79, dashes.length],
    );
    for (const dash of dashes) pairs.push([49, dash]);
  }
  pairs.push([98, 0], [0, "ENDSEC"], [0, "EOF"]);
  return pairs.flat().join("\n");
}
