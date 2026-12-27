import { describe, expect, it } from "vitest";
import {
  type CcittDecodeStats,
  decodeCcittGroup3,
  decodeCcittGroup3WithStats,
  decodeCcittGroup4,
  decodeCcittGroup4WithStats,
  MAX_CCITT_EOL_BITS_FACTOR,
  MAX_CCITT_EOL_BITS_OVERHEAD,
  MAX_CCITT_MAKEUP_DIVISOR,
  MAX_CCITT_MAKEUP_OVERHEAD,
  MAX_CCITT_OUTPUT_BYTES,
  MAX_CCITT_ROW_STEP_FACTOR,
  MAX_CCITT_ROW_STEP_OVERHEAD,
  maxCcittEolBits,
  maxCcittRowSteps,
  maxCcittRunMakeups,
} from "../src/adapters/tiff-ccitt.js";
import { VellumError } from "../src/errors.js";

class BitWriter {
  private readonly bytes: number[] = [];
  private cur = 0;
  private bits = 0;

  write(value: number, len: number): void {
    for (let i = len - 1; i >= 0; i--) {
      this.cur = (this.cur << 1) | ((value >> i) & 1);
      this.bits += 1;
      if (this.bits === 8) {
        this.bytes.push(this.cur);
        this.cur = 0;
        this.bits = 0;
      }
    }
  }

  alignByte(): void {
    if (this.bits > 0) {
      this.cur <<= 8 - this.bits;
      this.bytes.push(this.cur);
      this.cur = 0;
      this.bits = 0;
    }
  }

  finish(): Uint8Array {
    this.alignByte();
    return new Uint8Array(this.bytes);
  }
}

function totalWork(s: CcittDecodeStats): number {
  return s.rowSteps + s.refScans + s.eolBits + s.pixelsFilled;
}

function encodeG3Alternating(width: number, height: number, withEol: boolean): Uint8Array {
  const bw = new BitWriter();
  for (let y = 0; y < height; y++) {
    if (withEol) bw.write(0x1, 12);
    else bw.alignByte();
    let isWhite = true;
    for (let x = 0; x < width; x++) {
      if (isWhite) bw.write(0x7, 6);
      else bw.write(0x2, 3);
      isWhite = !isWhite;
    }
  }
  return bw.finish();
}

function encodeG4HorizontalAlternatingOnWhite(width: number): Uint8Array {
  const bw = new BitWriter();
  for (let i = 0; i < width / 2; i++) {
    bw.write(0x1, 3); // H
    bw.write(0x7, 6); // W(1)
    bw.write(0x2, 3); // B(1)
  }
  return bw.finish();
}

function encodeG4V0Rows(width: number, height: number): Uint8Array {
  const bw = new BitWriter();
  for (let i = 0; i < width / 2; i++) {
    bw.write(0x1, 3);
    bw.write(0x7, 6);
    bw.write(0x2, 3);
  }
  for (let y = 1; y < height; y++) {
    for (let x = 0; x < width; x++) bw.write(0x1, 1);
  }
  return bw.finish();
}

describe("Phase 104-2 CCITT Group 3/4 linear decode limits (#1557)", () => {
  it("matches exact Rust constants and guards dimension/integer overflow", () => {
    expect(MAX_CCITT_ROW_STEP_FACTOR).toBe(4);
    expect(MAX_CCITT_ROW_STEP_OVERHEAD).toBe(64);
    expect(MAX_CCITT_MAKEUP_DIVISOR).toBe(64);
    expect(MAX_CCITT_MAKEUP_OVERHEAD).toBe(4);
    expect(MAX_CCITT_EOL_BITS_FACTOR).toBe(16);
    expect(MAX_CCITT_EOL_BITS_OVERHEAD).toBe(256);
    expect(MAX_CCITT_OUTPUT_BYTES).toBe(128 * 1024 * 1024);

    expect(maxCcittRowSteps(8)).toBe(96);
    expect(maxCcittRowSteps(1728)).toBe(6976);
    expect(maxCcittRowSteps(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);
    expect(maxCcittRunMakeups(8)).toBe(4);
    expect(maxCcittRunMakeups(1728)).toBe(31);
    expect(maxCcittEolBits(8)).toBe(384);
    expect(maxCcittEolBits(Number.MAX_SAFE_INTEGER)).toBe(Number.MAX_SAFE_INTEGER);

    expect(() => decodeCcittGroup3(new Uint8Array([0]), 0, 1, false)).toThrow(VellumError);
    expect(() => decodeCcittGroup4(new Uint8Array([0]), 8, 0)).toThrow(VellumError);
    expect(() => decodeCcittGroup3(new Uint8Array([0]), 1_000_000, 2_000, false)).toThrow(
      VellumError,
    );
    expect(() => decodeCcittGroup4(new Uint8Array([0]), Number.MAX_SAFE_INTEGER, 1)).toThrow(
      VellumError,
    );
  });

  it("throws VellumError when zero-length runs, makeups, vertical loops, or EOL search exceed caps", () => {
    // G3 1D zero-length run loop: W(0) + B(0) repeated 60 times (120 > 96).
    const g3Zero = new BitWriter();
    for (let i = 0; i < 60; i++) {
      g3Zero.write(0x35, 8);
      g3Zero.write(0x37, 10);
    }
    try {
      decodeCcittGroup3(g3Zero.finish(), 8, 1, false);
      expect.unreachable("expected VellumError");
    } catch (err) {
      expect(err).toBeInstanceOf(VellumError);
      expect((err as VellumError).code).toBe("DOCUMENT_OPEN_FAILED");
      expect((err as VellumError).message).toContain("row work limit");
    }

    // G3 1D repeated makeup codes W(2560)
    const g3Makeup = new BitWriter();
    for (let i = 0; i < 10; i++) g3Makeup.write(0x1f, 12);
    expect(() => decodeCcittGroup3(g3Makeup.finish(), 8, 1, false)).toThrow(/makeup limit/);

    // G4 horizontal zero-length run loop
    const g4Zero = new BitWriter();
    for (let i = 0; i < 40; i++) {
      g4Zero.write(0x1, 3);
      g4Zero.write(0x35, 8);
      g4Zero.write(0x37, 10);
    }
    expect(() => decodeCcittGroup4(g4Zero.finish(), 8, 1)).toThrow(/row work limit/);

    // G4 vertical zero-progress loop with V(-3) clamping to startX
    const g4Vert = new BitWriter();
    g4Vert.write(0x1, 3);
    g4Vert.write(0x28, 8); // W(39)
    g4Vert.write(0x18, 9); // B(15)
    g4Vert.write(0x1, 1); // V(0) -> end
    for (let i = 0; i < 400; i++) g4Vert.write(0x2, 7);
    expect(() => decodeCcittGroup4(g4Vert.finish(), 64, 2)).toThrow(/row work limit/);

    // G3 EOL search limit (1600 bits > 384 cap for width=8)
    expect(() => decodeCcittGroup3(new Uint8Array(200).fill(0xff), 8, 1, true)).toThrow(
      /EOL search limit/,
    );
  });

  it("safely clamps oversized runs exceeding remaining row width", () => {
    const g3 = new BitWriter();
    g3.write(0x1f, 12); // W(2560)
    g3.write(0x35, 8); // W(0)
    expect(Array.from(decodeCcittGroup3(g3.finish(), 8, 1, false))).toEqual([0x00]);

    const g4 = new BitWriter();
    g4.write(0x1, 3); // H
    g4.write(0x1f, 12); // W(2560)
    g4.write(0x35, 8); // W(0)
    g4.write(0x1f, 12); // B(2560)
    g4.write(0x37, 10); // B(0)
    expect(Array.from(decodeCcittGroup4(g4.finish(), 8, 1))).toEqual([0x00]);
  });

  it("scales deterministic work counters linearly when doubling width or height", () => {
    // 1. G3 1D alternating W=256 vs W=512
    const g3W1 = decodeCcittGroup3WithStats(encodeG3Alternating(256, 1, false), 256, 1, false);
    const g3W2 = decodeCcittGroup3WithStats(encodeG3Alternating(512, 1, false), 512, 1, false);
    expect(g3W1.data.every((b) => b === 0x55)).toBe(true);
    expect(g3W2.data.every((b) => b === 0x55)).toBe(true);
    expect(totalWork(g3W2.stats) / totalWork(g3W1.stats)).toBeLessThanOrEqual(2.05);

    // 2. G4 horizontal alternating on all-white ref (quadratic trap without run cache)
    const g4W1 = decodeCcittGroup4WithStats(encodeG4HorizontalAlternatingOnWhite(256), 256, 1);
    const g4W2 = decodeCcittGroup4WithStats(encodeG4HorizontalAlternatingOnWhite(512), 512, 1);
    expect(g4W1.data.every((b) => b === 0x55)).toBe(true);
    expect(g4W2.data.every((b) => b === 0x55)).toBe(true);
    expect(g4W1.stats.refScans).toBeLessThanOrEqual(256 * 2);
    expect(g4W2.stats.refScans).toBeLessThanOrEqual(512 * 2);
    expect(g4W2.stats.refScans / g4W1.stats.refScans).toBeLessThanOrEqual(2.05);
    expect(totalWork(g4W2.stats) / totalWork(g4W1.stats)).toBeLessThanOrEqual(2.05);

    // 3. G4 multi-row height doubling H=16 vs H=32
    const g4H1 = decodeCcittGroup4WithStats(encodeG4V0Rows(128, 16), 128, 16);
    const g4H2 = decodeCcittGroup4WithStats(encodeG4V0Rows(128, 32), 128, 32);
    expect(totalWork(g4H2.stats) / totalWork(g4H1.stats)).toBeLessThanOrEqual(2.05);
  });

  it("matches exact Rust deterministic counters on valid G3 1D/2D and G4 vectors", () => {
    // G3 1D EOL
    const g3Eol = new BitWriter();
    g3Eol.write(0x1, 12);
    g3Eol.write(0xb, 4); // W(4)
    g3Eol.write(0x2, 2); // B(3)
    g3Eol.write(0x7, 6); // W(1)
    const r1 = decodeCcittGroup3WithStats(g3Eol.finish(), 8, 1, true, false);
    expect(Array.from(r1.data)).toEqual([0b0000_1110]);
    expect(r1.stats).toMatchObject({
      rowsDecoded: 1,
      rowSteps: 3,
      eolBits: 12,
      pixelsFilled: 3,
    });

    // G3 2D
    const g32d = new BitWriter();
    g32d.write(0x1, 12);
    g32d.write(1, 1); // 1D tag
    g32d.write(0xb, 4);
    g32d.write(0x2, 2);
    g32d.write(0x7, 6);
    g32d.write(0x1, 12);
    g32d.write(0, 1); // 2D tag
    g32d.write(0x1, 1);
    g32d.write(0x1, 1);
    g32d.write(0x1, 1);
    const r2 = decodeCcittGroup3WithStats(g32d.finish(), 8, 2, true, true);
    expect(Array.from(r2.data)).toEqual([0b0000_1110, 0b0000_1110]);
    expect(r2.stats.rowsDecoded).toBe(2);

    // G4 2 rows
    const g4 = new BitWriter();
    g4.write(0x1, 3);
    g4.write(0xb, 4);
    g4.write(0x2, 2);
    g4.write(0x1, 1);
    g4.write(0x1, 1);
    g4.write(0x1, 1);
    g4.write(0x1, 1);
    const r3 = decodeCcittGroup4WithStats(g4.finish(), 8, 2);
    expect(Array.from(r3.data)).toEqual([0b0000_1110, 0b0000_1110]);
    expect(r3.stats).toMatchObject({
      rowsDecoded: 2,
      rowSteps: 7,
      pixelsFilled: 6,
    });
  });
});
