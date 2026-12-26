// Synthetic Part 10, Explicit VR Little Endian. No patient information.
export function buildPartialDicom(
  mode: "metadata" | "pixels" | "complete" = "metadata",
  side = 2,
): Uint8Array<ArrayBuffer> {
  const text = (s: string) => [...new TextEncoder().encode(s)];
  const bytes = [...new Uint8Array(128), ...text("DICM")];
  const syntax = text("1.2.840.10008.1.2.1\0");
  bytes.push(2, 0, 16, 0, ...text("UI"), syntax.length, 0, ...syntax);
  bytes.push(8, 0, 96, 0, ...text("CS"), 2, 0, ...text("OT"));
  bytes.push(40, 0, 16, 0, ...text("US"), 2, 0, side & 255, side >> 8);
  bytes.push(40, 0, 17, 0, ...text("US"), 2, 0, side & 255, side >> 8);
  bytes.push(40, 0, 0, 1, ...text("US"), 2, 0, 8, 0);
  const n = side * side;
  bytes.push(0xe0, 0x7f, 16, 0, ...text("OB"), 0, 0, n & 255, (n >> 8) & 255, n >> 16, 0);
  // Four gray squares, preserving the two-by-two example for unit tests.
  for (let y = 0; y < (mode === "pixels" ? side / 2 : side); y++) {
    for (let x = 0; x < side; x++) bytes.push((x < side / 2 ? 0 : 85) + (y < side / 2 ? 0 : 170));
  }
  if (mode === "metadata") bytes.push(1, 0x80, 16, 0, ...text("LO"), 8, 0, ...text("EX"));
  return new Uint8Array(bytes);
}
