function sweep(distance: Float32Array, width: number, height: number, direction: 1 | -1): void {
  const stride = width + 2;
  const row = direction * stride;
  for (let y = 0; y < height; y++) {
    let i = direction === 1 ? (y + 1) * stride + 1 : (height - y) * stride + width;
    for (let x = 0; x < width; x++, i += direction) {
      distance[i] = Math.min(
        distance[i] ?? 0,
        (distance[i - direction] ?? 0) + 1,
        (distance[i - row] ?? 0) + 1,
        (distance[i - row - 1] ?? 0) + Math.SQRT2,
        (distance[i - row + 1] ?? 0) + Math.SQRT2,
      );
    }
  }
}

/** Feather inward from the actual painted silhouette, leaving the original colors untouched. */
export function softenEdge({ data, width, height }: ImageData, radius: number): void {
  if (!(radius > 0)) return;
  // The sentinel border keeps cropped raster boundaries from becoming artificial transparent edges.
  const stride = width + 2;
  const distance = new Float32Array(stride * (height + 2)).fill(radius + 1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[(y * width + x) * 4 + 3]) distance[(y + 1) * stride + x + 1] = 0;
    }
  }
  // Two chamfer passes approximate distance to the nearest transparent pixel.
  sweep(distance, width, height, 1);
  sweep(distance, width, height, -1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const near = distance[(y + 1) * stride + x + 1] ?? 0;
      const position = Math.min(1, Math.max(0, (near - 0.5) / radius));
      const alpha = (y * width + x) * 4 + 3;
      data[alpha] = (data[alpha] ?? 0) * position * position * (3 - 2 * position);
    }
  }
}
