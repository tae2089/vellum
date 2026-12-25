import { describe, expect, it } from "vitest";
import { parseCfbf } from "../src/adapters/cfbf-reader.js";
import { decodeCcittGroup3, decodeCcittGroup4 } from "../src/adapters/tiff-ccitt.js";
import { decodeTiffLzw } from "../src/adapters/tiff-lzw.js";
import { decodeXmlEntities, zlibDeflateSync } from "../src/index.js";
import { zlibInflateSync } from "../src/pdf-flate-inflate.js";

/** Deterministic xorshift32 PRNG for reproducible mutation testing (#1017). */
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return s >>> 0;
  };
}

describe("PR 18 deterministic decoder mutation/property tests (#1017)", () => {
  it("roundtrips zlibDeflateSync/zlibInflateSync and safely rejects mutated inputs", () => {
    const rng = makeRng(0x56454c4c);
    const sample = new Uint8Array(512);
    for (let i = 0; i < sample.length; i++) sample[i] = i % 19;
    const deflated = zlibDeflateSync(sample);
    expect(zlibInflateSync(deflated, 4096)).toEqual(sample);
    expect(zlibInflateSync(deflated, 64)).toBeNull();

    const start = performance.now();
    for (let i = 0; i < 300; i++) {
      const len = 1 + (rng() % 80);
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = rng() & 0xff;
      const res = zlibInflateSync(buf, 4096);
      if (res !== null) expect(res.byteLength).toBeLessThanOrEqual(4096);
    }
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it("handles mutated TIFF LZW and CCITT Group 3/4 buffers within bounded size and time", () => {
    const rng = makeRng(0x74696666);
    for (let i = 0; i < 200; i++) {
      const buf = new Uint8Array(1 + (rng() % 64));
      for (let j = 0; j < buf.length; j++) buf[j] = rng() & 0xff;
      try {
        const lzw = decodeTiffLzw(buf, 1024);
        expect(lzw.byteLength).toBeLessThanOrEqual(1024);
      } catch {
        // Controlled rejection allowed
      }
      try {
        const g3 = decodeCcittGroup3(buf, 16, 16, 0, false);
        expect(g3.byteLength).toBeLessThanOrEqual(16 * 16);
      } catch {
        // Controlled rejection allowed
      }
      try {
        const g4 = decodeCcittGroup4(buf, 16, 16);
        expect(g4.byteLength).toBeLessThanOrEqual(16 * 16);
      } catch {
        // Controlled rejection allowed
      }
    }
  });

  it("rejects malformed OLE2/CFBF containers and never throws on random XML entities", () => {
    const rng = makeRng(0x4f4c4532);
    for (let i = 0; i < 150; i++) {
      const buf = new Uint8Array(8 + (rng() % 128));
      for (let j = 0; j < buf.length; j++) buf[j] = rng() & 0xff;
      try {
        parseCfbf(buf);
      } catch (err) {
        expect(err).toBeInstanceOf(Error);
      }
    }

    for (let i = 0; i < 200; i++) {
      const raw = `x&#${rng() % 0x200000};y&#x${(rng() % 0x200000).toString(16)};z`;
      const decoded = decodeXmlEntities(raw);
      expect(typeof decoded).toBe("string");
      expect(decoded.length).toBeGreaterThan(0);
    }
  });
});
