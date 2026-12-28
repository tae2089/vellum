interface PixelScale {
  x: number;
  y: number;
}

function ascii(view: DataView, offset: number, value: string): boolean {
  return (
    offset + value.length <= view.byteLength &&
    [...value].every((c, i) => view.getUint8(offset + i) === c.charCodeAt(0))
  );
}

function resolution(x: number, y: number, inchesPerUnit: number): PixelScale | undefined {
  if (!x || !y || !inchesPerUnit) return;
  return { x: (72 * inchesPerUnit) / x, y: (72 * inchesPerUnit) / y };
}

function jfifScale(view: DataView): PixelScale | undefined {
  if (view.byteLength < 14 || !ascii(view, 0, "JFIF\0")) return;
  const unit = view.getUint8(7);
  return resolution(
    view.getUint16(8),
    view.getUint16(10),
    unit === 1 ? 1 : unit === 2 ? 1 / 2.54 : 0,
  );
}

const EXIF_SHORT = 3;
const EXIF_RATIONAL = 5;
function rationalValue(tiff: DataView, at: number, little: boolean): number | undefined {
  const ptr = tiff.getUint32(at, little);
  if (ptr + 8 > tiff.byteLength) return;
  const divisor = tiff.getUint32(ptr + 4, little);
  if (divisor) return tiff.getUint32(ptr, little) / divisor;
}

function exifValues(tiff: DataView, little: boolean, ifd: number) {
  const count = tiff.getUint16(ifd, little);
  if (ifd + 2 + count * 12 > tiff.byteLength) return;
  const values = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const node = ifd + 2 + i * 12;
    const tag = tiff.getUint16(node, little);
    if (![0x112, 0x11a, 0x11b, 0x128].includes(tag) || tiff.getUint32(node + 4, little) !== 1)
      continue;
    const type = tiff.getUint16(node + 2, little);
    const shortField = tag === 0x112 || tag === 0x128;
    if (shortField && type === EXIF_SHORT) values.set(tag, tiff.getUint16(node + 8, little));
    if (!shortField && type === EXIF_RATIONAL) {
      const value = rationalValue(tiff, node + 8, little);
      if (value !== undefined) values.set(tag, value);
    }
  }
  return values;
}

function exifMetadata(view: DataView): { scale?: PixelScale; transposed: boolean } | undefined {
  if (view.byteLength < 14 || !ascii(view, 0, "Exif\0\0")) return;
  const tiff = new DataView(view.buffer, view.byteOffset + 6, view.byteLength - 6);
  const order = tiff.getUint16(0);
  if (order !== 0x4949 && order !== 0x4d4d) return;
  const little = order === 0x4949;
  if (tiff.getUint16(2, little) !== 42) return;
  const ifd = tiff.getUint32(4, little);
  if (ifd < 8 || ifd + 2 > tiff.byteLength) return;
  const values = exifValues(tiff, little, ifd);
  if (!values) return;
  const unit = values.get(0x128) ?? 2;
  const orientation = values.get(0x112) ?? 1;
  const scale = resolution(
    values.get(0x11a) ?? 0,
    values.get(0x11b) ?? 0,
    unit === 2 ? 1 : unit === 3 ? 1 / 2.54 : 0,
  );
  return { scale, transposed: orientation >= 5 && orientation <= 8 };
}

function* jpegSegments(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 2; offset + 4 <= view.byteLength; ) {
    if (bytes[offset++] !== 0xff) break;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (!marker || marker === 0xda || marker === 0xd9 || offset + 2 > view.byteLength) break;
    if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > view.byteLength) break;
    if (marker === 0xe0 || marker === 0xe1)
      yield { marker, data: new DataView(view.buffer, view.byteOffset + offset + 2, length - 2) };
    offset += length;
  }
}

/** JPEG physical spacing from EXIF or JFIF, in points per decoded (oriented) pixel. */
export function jpegPhysicalPixelScale(bytes: Uint8Array): PixelScale | undefined {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return;
  let jfif: PixelScale | undefined;
  let exif: ReturnType<typeof exifMetadata>;
  for (const { marker, data } of jpegSegments(bytes)) {
    if (marker === 0xe0) jfif ??= jfifScale(data);
    if (marker === 0xe1) exif ??= exifMetadata(data);
  }
  const scale = exif?.scale ?? jfif;
  return exif?.transposed && scale ? { x: scale.y, y: scale.x } : scale;
}
