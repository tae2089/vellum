import { afterEach, describe, expect, it, vi } from "vitest";
import { convertHwpPagesToPdfBytes } from "../src/worker/hwp-pdf-export.js";

/** Canvas stand-in: every visible character paints a solid box the size of its advance. */
class FakeCanvas {
  constructor(
    public width: number,
    public height: number,
  ) {}
  getContext() {
    let box = { x: 0, y: 0, w: 0, h: 0 };
    const em = () => Number.parseFloat(/([\d.]+)px/.exec(context.font)?.[1] ?? "10");
    const context = {
      font: "10px sans-serif",
      fillStyle: "",
      textBaseline: "",
      clearRect: () => {
        box = { x: 0, y: 0, w: 0, h: 0 };
      },
      measureText: (text: string) => ({ width: [...text].length * em() }),
      fillText: (text: string, x: number, y: number) => {
        if (text.trim()) box = { x, y: y - em() * 0.8, w: em() * 0.9, h: em() * 0.8 };
      },
      getImageData: (_x: number, _y: number, w: number, h: number) => {
        const data = new Uint8ClampedArray(w * h * 4);
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++)
            if (x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h)
              data[(y * w + x) * 4 + 3] = 255;
        return { data };
      },
    };
    return context;
  }
}

const A4 = { width: 595, height: 842 };
const decode = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);

function objects(pdf: string): Map<string, string> {
  return new Map(
    [...pdf.matchAll(/(?:^|\n)(\d+) 0 obj\n([\s\S]*?)\nendobj/g)].map((m) => [
      m[1] ?? "",
      m[2] ?? "",
    ]),
  );
}

/** Reads each shown code back as its ToUnicode text and its embedded glyph program. */
function shownGlyphs(pdf: string): { text: string; program: string; x: number }[] {
  const objs = objects(pdf);
  const ref = (body: string, key: string) =>
    objs.get(new RegExp(`/${key} (\\d+) 0 R`).exec(body)?.[1] ?? "") ?? "";
  const shown: { text: string; program: string; x: number }[] = [];
  for (const page of [...objs.values()].filter((body) => /\/Type \/Page\b/.test(body))) {
    const fonts = ref(page, "Font");
    const runs = ref(page, "Contents").matchAll(
      /BT \/(\S+) \S+ Tf 1 0 0 1 (\S+) \S+ Tm <([0-9A-F]+)> Tj ET/g,
    );
    for (const [, name = "", x = "", hex = ""] of runs) {
      const font = ref(fonts, name);
      const cmap = ref(font, "ToUnicode");
      for (const code of hex.match(/../g) ?? []) {
        const units = new RegExp(`<${code}> <([0-9A-F]+)>`).exec(cmap)?.[1] ?? "";
        const text = (units.match(/.{4}/g) ?? [])
          .map((unit) => String.fromCharCode(Number.parseInt(unit, 16)))
          .join("");
        const names = /\/Differences \[1 ([^\]]*)\]/.exec(font)?.[1]?.split(" ") ?? [];
        const glyphName = names[Number.parseInt(code, 16) - 1]?.slice(1) ?? "missing";
        shown.push({ text, program: ref(font, glyphName), x: Number(x) });
      }
    }
  }
  return shown;
}

describe("HWP PDF export glyphs (#2534)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("embeds a drawn glyph and its text for every Korean character", () => {
    vi.stubGlobal("OffscreenCanvas", FakeCanvas);
    const pdf = decode(convertHwpPagesToPdfBytes([{ ...A4, text: "Vellum 한글 문서" }]));

    const glyphs = shownGlyphs(pdf);
    expect(glyphs.map((glyph) => glyph.text).join("")).toBe("한글문서");
    for (const glyph of glyphs) expect(glyph.program).toMatch(/\/IM true[\s\S]*ID [0-9A-F]*F/);
    expect(pdf).toContain("(Vellum ) Tj");
    expect(pdf).not.toContain("HYGoThic");
  });

  it("keeps text beyond one font's 255 codes and stores repeated glyphs once", () => {
    vi.stubGlobal("OffscreenCanvas", FakeCanvas);
    const text = Array.from({ length: 600 }, (_, i) => String.fromCharCode(0xac00 + i)).join("");
    const once = convertHwpPagesToPdfBytes([{ ...A4, text }]);
    const pages = Array.from({ length: 10 }, () => ({ ...A4, text }));
    const repeated = convertHwpPagesToPdfBytes(pages);

    expect(
      shownGlyphs(decode(once))
        .map((glyph) => glyph.text)
        .join(""),
    ).toBe(text);
    expect(repeated.byteLength).toBeLessThan(once.byteLength * 1.5);
  });

  it("maps decomposed Hangul and characters outside the BMP to their full text", () => {
    vi.stubGlobal("OffscreenCanvas", FakeCanvas);
    const text = "\u1112\u1161\u11ab\u{20000}";
    const glyphs = shownGlyphs(decode(convertHwpPagesToPdfBytes([{ ...A4, text }])));

    expect(glyphs.map((glyph) => glyph.text)).toEqual(["\u1112\u1161\u11ab", "\u{20000}"]);
  });

  it("wraps wide symbols by their drawn width so they stay on the page", () => {
    vi.stubGlobal("OffscreenCanvas", FakeCanvas);
    const pdf = decode(convertHwpPagesToPdfBytes([{ ...A4, text: "—".repeat(90) }]));

    const longest = Math.max(
      ...[...pdf.matchAll(/<([0-9A-F]+)> Tj/g)].map((m) => m[1]?.length ?? 0),
    );
    expect((longest / 2) * 11).toBeLessThanOrEqual(A4.width - 96);
  });

  it("writes valid cross-reference offsets", () => {
    vi.stubGlobal("OffscreenCanvas", FakeCanvas);
    const pdf = decode(convertHwpPagesToPdfBytes([{ ...A4, text: "한글" }]));
    const xref = pdf.slice(pdf.lastIndexOf("\nxref\n") + 1);
    [...xref.matchAll(/^(\d{10}) 00000 n/gm)].forEach((entry, i) => {
      expect(pdf.slice(Number(entry[1])).startsWith(`${i + 1} 0 obj`)).toBe(true);
    });
  });
});
