/** Synthetic scans from #4008: vivid shapes, stamps and blur, whose colours ring across box edges. */

export interface ScanImage {
  w: number;
  h: number;
  /** Page size in points. */
  pageW: number;
  pageH: number;
  bgra: Uint8Array;
}

export interface PtBox {
  x: number;
  /** Measured from the top of the page. */
  y: number;
  w: number;
  h: number;
}

type Rgb = readonly [number, number, number];

const PAGE_W = 595;
const PAGE_H = 842;
const VIVID: readonly Rgb[] = [
  [255, 0, 0],
  [0, 0, 255],
  [255, 255, 0],
  [0, 255, 0],
  [255, 0, 255],
  [0, 255, 255],
  [255, 255, 255],
  [0, 0, 0],
];

/** mulberry32: small seeded generator, so failures reproduce. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function blankScan(dpi: number, [r, g, b]: Rgb): ScanImage {
  const w = Math.floor((PAGE_W * dpi) / 72);
  const h = Math.floor((PAGE_H * dpi) / 72);
  const bgra = new Uint8Array(w * h * 4);
  for (let i = 0; i < bgra.length; i += 4) bgra.set([b, g, r, 255], i);
  return { w, h, pageW: PAGE_W, pageH: PAGE_H, bgra };
}

/** Paints pixels whose distance from (cx, cy) is within [inner, outer]. */
function ring(im: ScanImage, cx: number, cy: number, inner: number, outer: number, c: Rgb): void {
  for (let y = Math.max(0, Math.ceil(cy - outer)); y <= Math.min(im.h - 1, cy + outer); y++) {
    for (let x = Math.max(0, Math.ceil(cx - outer)); x <= Math.min(im.w - 1, cx + outer); x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d <= outer && d >= inner) im.bgra.set([c[2], c[1], c[0]], (y * im.w + x) * 4);
    }
  }
}

export function addNoise(im: ScanImage, sigma: number): ScanImage {
  const rnd = seededRandom(11);
  for (let i = 0; i < im.bgra.length; i++) {
    if (i % 4 === 3) continue;
    const gauss = Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
    im.bgra[i] = Math.max(0, Math.min(255, Math.round(im.bgra[i] + gauss * sigma)));
  }
  return im;
}

/** Box blur applied twice, close to a small Gaussian. */
export function blur(im: ScanImage, radius: number): ScanImage {
  const pass = (step: number, count: number, lines: number, lineStep: number) => {
    const line = new Uint8Array(count);
    for (let l = 0; l < lines; l++) {
      for (let c = 0; c < 3; c++) {
        const base = l * lineStep + c;
        for (let i = 0; i < count; i++) line[i] = im.bgra[base + i * step];
        for (let i = 0; i < count; i++) {
          let sum = 0;
          for (let k = -radius; k <= radius; k++) {
            sum += line[Math.max(0, Math.min(count - 1, i + k))];
          }
          im.bgra[base + i * step] = Math.round(sum / (2 * radius + 1));
        }
      }
    }
  };
  for (let n = 0; n < 2; n++) {
    pass(4, im.w, im.h, im.w * 4);
    pass(im.w * 4, im.h, im.w, 4);
  }
  return im;
}

/** 500 vivid discs on grey: nearly every box edge crosses a saturated colour. */
export function vividScan(dpi: number): ScanImage {
  const im = blankScan(dpi, [200, 200, 200]);
  const rnd = seededRandom(3);
  const k = dpi / 72;
  for (let i = 0; i < 500; i++) {
    const cx = rnd() * im.w;
    const cy = rnd() * im.h;
    ring(im, cx, cy, 0, (5 + rnd() * 40) * k, VIVID[Math.floor(rnd() * VIVID.length)]);
  }
  return im;
}

/** Rows of dark glyph-sized rings with red seals over them. */
export function stampScan(dpi: number): ScanImage {
  const im = blankScan(dpi, [250, 249, 245]);
  const rnd = seededRandom(5);
  const k = dpi / 72;
  for (let y = 60; y < 780; y += 14) {
    for (let x = 50; x < 540; x += 6 + rnd() * 5)
      ring(im, x * k, y * k, 2 * k, 3 * k, [25, 25, 30]);
  }
  for (const [cx, cy] of [
    [430, 700],
    [150, 300],
    [300, 480],
  ]) {
    ring(im, cx * k, cy * k, 34 * k, 40 * k, [215, 20, 25]);
    ring(im, cx * k, cy * k, 0, 18 * k, [215, 20, 25]);
  }
  return addNoise(im, 4);
}

/** Varied boxes: ordinary ones, 3-6pt slivers and boxes that touch or cross a page edge. */
export function variedBoxes(count: number, seed = 1): PtBox[] {
  const rnd = seededRandom(seed);
  return Array.from({ length: count }, (_, i) => {
    let w = 15 + rnd() * 185;
    let h = 8 + rnd() * 52;
    if (i % 5 === 1) h = 3 + rnd() * 3;
    if (i % 5 === 2) w = 3 + rnd() * 3;
    let x = rnd() * (PAGE_W - w);
    let y = rnd() * (PAGE_H - h);
    if (i % 5 === 3) {
      if (i % 2) x = rnd() < 0.5 ? 0 : PAGE_W - w;
      else y = rnd() < 0.5 ? 0 : PAGE_H - h;
    }
    return { x, y, w, h };
  });
}
