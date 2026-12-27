import { describe, expect, it } from "vitest";
import type { Annotation } from "../src/annotation-types.js";
import { filterXfdfByAnnotationIds } from "../src/annotation-xfdf-filter.js";
import { VellumError } from "../src/errors.js";
import type { PageInfo } from "../src/types.js";
import { importStoreXfdf } from "../src/worker/annotation-store-bridge.js";
import {
  MAX_XFDF_ANNOTATION_COUNT,
  MAX_XFDF_INPUT_BYTES,
  normalizeXfdfBodyForPageSizes,
  normalizeXfdfForPageSizes,
  widthToPdfPt,
} from "../src/worker/annotation-store-xfdf-norm.js";
import { decodeXmlEntities } from "../src/xml-entities.js";

function extractAttr(xml: string, tag: string, attr: string): string {
  const tagRe = new RegExp(`<${tag}\\b[^>]*>`, "i");
  const m = tagRe.exec(xml);
  const attrRe = new RegExp(`(?:^|\\s)${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const am = attrRe.exec(m?.[0] ?? "");
  return am?.[1] ?? am?.[2] ?? "";
}

function extractAllIds(xml: string): string[] {
  const ids: string[] = [];
  for (const m of xml.matchAll(/(?:^|\s)name\s*=\s*(?:"([^"]+)"|'([^']+)')/g)) {
    ids.push(decodeXmlEntities(m[1] ?? m[2] ?? ""));
  }
  return ids;
}

describe("Phase 89-2: XFDF filter XML decoding, linear coords & sub-1pt widths", () => {
  it("#1354 decodes XML entities in name/id attributes and preserves original IDs", () => {
    const xfdf =
      '<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>' +
      '<text page="0" name="A&amp;B" rect="1,2,3,4"><contents>memo</contents></text>' +
      "</annots></xfdf>";
    const filtered = filterXfdfByAnnotationIds(xfdf, [{ id: "A&B" }], ["A&B"]);
    expect(filtered).toContain('name="A&amp;B"');
    expect(filtered).toContain("<contents>memo</contents>");
    expect(extractAllIds(filtered)).toEqual(["A&B"]);
  });

  it("#1354 keeps only selected special-char and plain annotations without double-decoding", () => {
    const xfdf = [
      '<xfdf xmlns="http://ns.adobe.com/xfdf/"><annots>',
      '<text page="0" name="A&amp;B" rect="1,2,3,4"><contents>amp</contents></text>',
      '<text page="0" name="A&amp;amp;B" rect="1,2,3,4"><contents>double</contents></text>',
      '<text page="0" name="A&lt;B&gt;C" rect="1,2,3,4"><contents>ltgt</contents></text>',
      '<text page="0" name=\'Q&quot;&amp;&apos;\' rect="1,2,3,4"><contents>sq</contents></text>',
      '<text page="0" name="A&#38;NUM" rect="1,2,3,4"><contents>dec</contents></text>',
      '<text page="0" name="A&#x26;HEX" rect="1,2,3,4"><contents>hex</contents></text>',
      '<text page="0" data-name="A&amp;B" name="plain-1" rect="1,2,3,4"><contents>p1</contents></text>',
      '<text page="0" name="plain-2" rect="1,2,3,4"><contents>p2</contents></text>',
      '<text page="0" name="R&amp;1" inreplyto="A&amp;B" rect="1,2,3,4"><contents>reply</contents></text>',
      "</annots></xfdf>",
    ].join("\n");
    const annots = [
      { id: "A&B" },
      { id: "A&amp;B" },
      { id: "A<B>C" },
      { id: "Q\"&'" },
      { id: "A&NUM" },
      { id: "A&HEX" },
      { id: "plain-1" },
      { id: "plain-2" },
      { id: "R&1", inReplyTo: "A&B" },
    ];

    const out = filterXfdfByAnnotationIds(xfdf, annots, [
      "A&B",
      "A<B>C",
      "Q\"&'",
      "A&NUM",
      "A&HEX",
      "plain-1",
      "R&1",
    ]);
    expect(extractAllIds(out)).toEqual([
      "A&B",
      "A<B>C",
      "Q\"&'",
      "A&NUM",
      "A&HEX",
      "plain-1",
      "R&1",
    ]);
    expect(out).not.toContain("double");
    expect(out).not.toContain("plain-2");
    expect(out).toContain('name="A&amp;B"');
    expect(out).toContain('name="A&lt;B&gt;C"');

    // Double-encoded attribute must NOT match single-ampersand ID.
    const onlyDouble = filterXfdfByAnnotationIds(xfdf, annots, ["A&amp;B"]);
    expect(extractAllIds(onlyDouble)).toEqual(["A&amp;B"]);
    expect(onlyDouble).not.toContain(">amp<");

    // Orphan reply with special char parent is rejected.
    expect(() => filterXfdfByAnnotationIds(xfdf, annots, ["R&1"])).toThrow(VellumError);
  });

  it("#1524 normalizes sub-1pt stroke widths (0.25pt, 0.5pt, 1pt) when coords are PDF points", () => {
    const pages: PageInfo[] = [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }];
    for (const pt of [0.25, 0.5, 1]) {
      const xfdf = `<xfdf><annots><square page="0" rect="200,300,300,400" color="#FF0000" width="${pt}"/></annots></xfdf>`;
      const out = normalizeXfdfBodyForPageSizes(xfdf, pages);
      const normW = Number.parseFloat(extractAttr(out, "square", "width"));
      expect(normW).toBeCloseTo(pt / 600, 6);
      expect(widthToPdfPt(normW, 600)).toBeCloseTo(pt, 2);
      // Verify it never blows up to 50% of page width.
      expect(widthToPdfPt(normW, 600)).toBeLessThan(2);
    }

    // Zero width remains zero.
    const zeroOut = normalizeXfdfBodyForPageSizes(
      '<xfdf><annots><square page="0" rect="200,300,300,400" width="0"/></annots></xfdf>',
      pages,
    );
    expect(extractAttr(zeroOut, "square", "width")).toBe("0");

    // Body-only PDF point coords (<vertices>, <gesture>) also normalize sub-1pt widths.
    const polyOut = normalizeXfdfBodyForPageSizes(
      '<xfdf><annots><polygon page="0" width="0.5"><vertices>100,100;200,200;150,300</vertices></polygon></annots></xfdf>',
      pages,
    );
    expect(Number.parseFloat(extractAttr(polyOut, "polygon", "width"))).toBeCloseTo(0.5 / 600, 6);

    const inkOut = normalizeXfdfBodyForPageSizes(
      '<xfdf><annots><ink page="0" width="0.25"><inklist><gesture>100,100;200,200</gesture></inklist></ink></annots></xfdf>',
      pages,
    );
    expect(Number.parseFloat(extractAttr(inkOut, "ink", "width"))).toBeCloseTo(0.25 / 600, 6);

    const lineOut = normalizeXfdfForPageSizes(
      '<xfdf><annots><line page="0" start="100,200" end="300,400" width="0.5"/></annots></xfdf>',
      pages,
    );
    expect(Number.parseFloat(extractAttr(lineOut, "line", "width"))).toBeCloseTo(0.5 / 600, 6);
  });

  it("#1524 preserves legacy Vellum normalized ratio widths when coordinates are in [0..1]", () => {
    const pages: PageInfo[] = [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }];
    for (const ratio of ["0.003333", "0.005", "0.5"]) {
      const xfdf = `<xfdf><annots><square page="0" rect="0.1,0.2,0.3,0.4" color="#FF0000" width="${ratio}"/></annots></xfdf>`;
      const out = normalizeXfdfBodyForPageSizes(xfdf, pages);
      expect(extractAttr(out, "square", "width")).toBe(ratio);
      expect(extractAttr(out, "square", "rect")).toBe("0.1,0.2,0.3,0.4");
    }
  });

  it("#1382 preserves rotated and cropped page coordinate and width normalization", () => {
    const pages: PageInfo[] = [
      { pageIndex: 0, width: 600, height: 400, rotation: 90, cropBox: [50, 100, 450, 700] },
      { pageIndex: 1, width: 400, height: 600, rotation: 180, cropBox: [100, 100, 500, 700] },
      { pageIndex: 2, width: 600, height: 400, rotation: 270, cropBox: [50, 100, 450, 700] },
    ];
    const xfdf = [
      "<xfdf><annots>",
      '<square page="0" rect="150,250,250,400" width="0.5"/>',
      '<square page="1" rect="200,200,300,350" width="0.25"/>',
      '<polygon page="2" width="1"><vertices>150,250;350,550</vertices></polygon>',
      "</annots></xfdf>",
    ].join("\n");
    const out = normalizeXfdfBodyForPageSizes(xfdf, pages);

    // Page 0: rotation 90, crop [50,100,450,700] => cw=400, ch=600, visualW=600
    // (150,250) -> x=(250-100)/600=0.25, y=(150-50)/400=0.25
    // (250,400) -> x=(400-100)/600=0.5,  y=(250-50)/400=0.5
    expect(out).toContain('rect="0.250000,0.250000,0.500000,0.500000"');
    expect(out).toContain(`width="${(0.5 / 600).toFixed(6)}"`);

    // Page 1: rotation 180, crop [100,100,500,700] => cw=400, ch=600, visualW=400
    // (200,200) -> x=(500-200)/400=0.75, y=(200-100)/600=0.166667
    // (300,350) -> x=(500-300)/400=0.5,  y=(350-100)/600=0.416667
    expect(out).toContain('rect="0.500000,0.166667,0.750000,0.416667"');
    expect(out).toContain(`width="${(0.25 / 400).toFixed(6)}"`);

    // Page 2: rotation 270, crop [50,100,450,700] => cw=400, ch=600, visualW=600
    // (150,250) -> x=(700-250)/600=0.75, y=(450-150)/400=0.75
    // (350,550) -> x=(700-550)/600=0.25, y=(450-350)/400=0.25
    expect(out).toContain("<vertices>0.750000,0.750000;0.250000,0.250000</vertices>");
    expect(out).toContain(`width="${(1 / 600).toFixed(6)}"`);
  });

  it("#1382 rejects oversized input and excess annotation count with VellumError without mutating store", () => {
    const pages: PageInfo[] = [{ pageIndex: 0, width: 600, height: 800, rotation: 90 }];
    const oversized = " ".repeat(MAX_XFDF_INPUT_BYTES + 1);
    expect(() => normalizeXfdfBodyForPageSizes(oversized, pages)).toThrow(VellumError);

    const tooMany = `<xfdf><annots>${'<text page="0" rect="10,10,20,20"/>'.repeat(
      MAX_XFDF_ANNOTATION_COUNT + 1,
    )}</annots></xfdf>`;
    expect(() => normalizeXfdfBodyForPageSizes(tooMany, pages)).toThrow(VellumError);

    // Ensure importStoreXfdf leaves existing annotations untouched on limit rejection.
    const existing: Annotation[] = [
      {
        id: "existing-1",
        pageIndex: 0,
        rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
        color: { r: 255, g: 0, b: 0, a: 255 },
        kind: { type: "note", contents: "keep me" },
      },
    ];
    let mutated = false;
    // biome-ignore-start lint/style/useNamingConvention: External WASM C ABI symbols
    const mockCore = {
      _vellum_rs_store_import_xfdf_with_page_sizes: () => {
        mutated = true;
        return 0;
      },
      _vellum_rs_store_replace_all: () => {
        mutated = true;
        return 1;
      },
    } as unknown as Parameters<typeof importStoreXfdf>[0];
    // biome-ignore-end lint/style/useNamingConvention: External WASM C ABI symbols
    expect(() => importStoreXfdf(mockCore, 1, tooMany, pages, { mode: "replace" })).toThrow(
      VellumError,
    );
    expect(mutated).toBe(false);
    expect(existing[0]?.id).toBe("existing-1");
  });

  it("#1382 processes many unclosed body tags linearly without quadratic backtracking", () => {
    const pages: PageInfo[] = [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }];
    const unclosed = `<xfdf><annots>${'<polygon page="0" rect="10,20,30,40" width="0.5">'.repeat(
      3_000,
    )}</annots></xfdf>`;
    const start = performance.now();
    const out = normalizeXfdfBodyForPageSizes(unclosed, pages);
    const elapsedMs = performance.now() - start;
    expect(out).toContain(`width="${(0.5 / 600).toFixed(6)}"`);
    expect(elapsedMs).toBeLessThan(1_000);
  });
});
