export type Orientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

const colors = {
  red: [220, 57, 68],
  green: [14, 153, 98],
  blue: [43, 104, 204],
  amber: [246, 170, 39],
};
const encoder = new TextEncoder();
const device = "VELLUM_TEST_DEVICE";
const clock = "0000:00:00 00:00:00";
const method = "VELLUM_GPS_STUB";
const thumbnailTag = "VELLUM_TEST_PREVIEW";

function surface(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Missing canvas context");
  return context;
}

export function imageBytes(dataUrl: string): Uint8Array {
  return Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), (c) => c.charCodeAt(0));
}

function jpeg(context: CanvasRenderingContext2D) {
  return imageBytes(context.canvas.toDataURL("image/jpeg", 0.98));
}

function segment(image: Uint8Array, marker: number, payload: Uint8Array) {
  const result = new Uint8Array(image.length + 4 + payload.length);
  const size = payload.length + 2;
  result.set([0xff, 0xd8, 0xff, marker, size >> 8, size & 255]);
  result.set(payload, 6);
  result.set(image.subarray(2), 6 + payload.length);
  return result;
}

function preview() {
  const context = surface(24, 16);
  context.fillStyle = "#79289d";
  context.fillRect(0, 0, 24, 16);
  context.fillStyle = "#fff";
  context.fillRect(6, 6, 12, 4);
  return segment(jpeg(context), 0xfe, encoder.encode(thumbnailTag));
}

// Little-endian TIFF offsets are relative to the first "II" in the APP1
// payload. GPS contains a test processing method only, with no coordinates.
function exif(orientation: Orientation) {
  const thumb = preview();
  const directorySize = (count: number) => 2 + count * 12 + 4;
  const root = 8;
  const exifIfd = root + directorySize(5);
  const gpsIfd = exifIfd + directorySize(1);
  const thumbIfd = gpsIfd + directorySize(2);
  let cursor = thumbIfd + directorySize(5);
  const tiff = new Uint8Array(cursor + 128 + thumb.length);
  const view = new DataView(tiff.buffer);
  tiff.set([0x49, 0x49, 42, 0, root, 0, 0, 0]);
  function store(data: Uint8Array) {
    const start = cursor;
    tiff.set(data, start);
    cursor += data.length + (data.length % 2);
    return start;
  }
  type Entry = [tag: number, type: number, count: number, value: number];
  function directory(at: number, entries: Entry[], next = 0) {
    view.setUint16(at, entries.length, true);
    let pos = at + 2;
    for (const [tag, type, count, value] of entries) {
      view.setUint16(pos, tag, true);
      view.setUint16(pos + 2, type, true);
      view.setUint32(pos + 4, count, true);
      view.setUint32(pos + 8, value, true);
      pos += 12;
    }
    view.setUint32(pos, next, true);
  }
  const model = encoder.encode(`${device}\0`);
  const date = encoder.encode(`${clock}\0`);
  const gps = encoder.encode(`ASCII\0\0\0${method}`);
  const dateOffset = store(date);
  directory(
    root,
    [
      [0x0110, 2, model.length, store(model)],
      [0x0112, 3, 1, orientation],
      [0x0132, 2, date.length, dateOffset],
      [0x8769, 4, 1, exifIfd],
      [0x8825, 4, 1, gpsIfd],
    ],
    thumbIfd,
  );
  directory(exifIfd, [[0x9003, 2, date.length, dateOffset]]);
  directory(gpsIfd, [
    [0, 1, 4, 0x00000302],
    [0x001b, 7, gps.length, store(gps)],
  ]);
  directory(thumbIfd, [
    [0x0100, 4, 1, 24],
    [0x0101, 4, 1, 16],
    [0x0103, 3, 1, 6],
    [0x0201, 4, 1, store(thumb)],
    [0x0202, 4, 1, thumb.length],
  ]);
  const payload = new Uint8Array(6 + cursor);
  payload.set(encoder.encode("Exif\0\0"));
  payload.set(tiff.subarray(0, cursor), 6);
  return payload;
}

/** No camera or file input. Each quadrant and the upright arrow are drawn here. */
export function jpegStampFixture(orientation: Orientation = 1): Uint8Array {
  const ctx = surface(240, 160);
  for (const [index, rgb] of Object.values(colors).entries()) {
    ctx.fillStyle = `rgb(${rgb.join(",")})`;
    ctx.fillRect((index % 2) * 120, Math.floor(index / 2) * 80, 120, 80);
  }
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(120, 80, 33, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#172b42";
  ctx.fill(new Path2D("M120 58 L140 81 H128 V100 H112 V81 H100 Z"));
  return segment(jpeg(ctx), 0xe1, exif(orientation));
}

export function metadataFlags(bytes: Uint8Array) {
  const text = new TextDecoder("latin1").decode(bytes);
  return {
    exif: text.includes("Exif\0\0") || text.includes("eXIf"),
    device: text.includes(device),
    time: text.includes(clock),
    gps: text.includes(method),
    thumbnail: text.includes(thumbnailTag),
  };
}

export function hasStampMetadata(bytes: Uint8Array) {
  return Object.values(metadataFlags(bytes)).some(Boolean);
}

/** Read the four quadrants in top-left, top-right, bottom-left, bottom-right order. */
export function pixelCorners(
  pixels: Uint8ClampedArray,
  stride: number,
  box: { left: number; top: number; width: number; height: number },
) {
  return [0, 1, 2, 3].map((index) => {
    const x = box.left + Math.floor(box.width * (index % 2 ? 0.8 : 0.2));
    const y = box.top + Math.floor(box.height * (index >= 2 ? 0.8 : 0.2));
    const start = 4 * (y * stride + x);
    return (
      Object.entries(colors).find(([, rgb]) =>
        rgb.every((channel, i) => Math.abs(pixels[start + i] - channel) <= 18),
      )?.[0] ?? "unknown"
    );
  });
}

export async function stampCorners(imageDataUrl: string): Promise<string[]> {
  const image = new Image();
  image.src = imageDataUrl;
  await image.decode();
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  const context = surface(width, height);
  context.drawImage(image, 0, 0);
  return pixelCorners(context.getImageData(0, 0, width, height).data, width, {
    left: 0,
    top: 0,
    width,
    height,
  });
}
