import { describe, expect, it } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import {
  createZipReadBudget,
  listZipEntries,
  ZIP_MAX_ENTRY_BYTES,
  ZIP_MAX_TOTAL_BYTES,
} from "../src/adapters/office-zip.js";
import { PPTX_MAX_SHAPES, parsePptxArchive } from "../src/adapters/pptx/pptx-parser.js";
import { loadReferencedMedia } from "../src/adapters/pptx/pptx-parser-media.js";
import { createPptxParseStats } from "../src/adapters/pptx/pptx-style-cache.js";
import type { PptxSlide } from "../src/adapters/pptx/pptx-types.js";
import { VellumError } from "../src/errors.js";

const enc = new TextEncoder();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c ^= data[i] ?? 0;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const stream = new CompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  await writer.write(copy);
  await writer.close();
  const out = new Uint8Array(await new Response(stream.readable).arrayBuffer());
  return out;
}

function buildCustomZip(
  files: Array<{
    name: string;
    method: 0 | 8;
    payload: Uint8Array;
    declaredUncompressedSize: number;
    crc?: number;
  }>,
): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const crc = f.crc ?? 0;
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, f.method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, f.payload.byteLength, true);
    lv.setUint32(22, f.declaredUncompressedSize, true);
    lv.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);
    localParts.push(lfh, f.payload);

    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, f.method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, f.payload.byteLength, true);
    cv.setUint32(24, f.declaredUncompressedSize, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);
    cdParts.push(cdh);

    offset += lfh.byteLength + f.payload.byteLength;
  }
  const cdSize = cdParts.reduce((s, p) => s + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const total = offset + cdSize + eocd.byteLength;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

function makeThemeXml(accent1: string, dk1 = "111827"): string {
  return `<a:theme><a:themeElements><a:clrScheme name="T">
    <a:dk1><a:srgbClr val="${dk1}"/></a:dk1>
    <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
    <a:accent1><a:srgbClr val="${accent1}"/></a:accent1>
  </a:clrScheme></a:themeElements></a:theme>`;
}

function makeShapeXml(
  id: number,
  x: number,
  y: number,
  bodyInner: string,
  opts?: { ph?: string; fill?: string; fontRefColor?: string },
): string {
  const ph = opts?.ph ? `<p:ph type="${opts.ph}"/>` : "";
  const fill = opts?.fill
    ? `<a:solidFill><a:srgbClr val="${opts.fill}"/></a:solidFill>`
    : "<a:noFill/>";
  const style = opts?.fontRefColor
    ? `<p:style><a:fontRef idx="minor"><a:srgbClr val="${opts.fontRefColor}"/></a:fontRef></p:style>`
    : "";
  return `<p:sp>
    <p:nvSpPr><p:cNvPr id="${id}" name="S${id}"/><p:cNvSpPr/><p:nvPr>${ph}</p:nvPr></p:nvSpPr>
    <p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="3810000" cy="1270000"/></a:xfrm>${fill}</p:spPr>
    ${style}
    <p:txBody><a:bodyPr/>${bodyInner}</p:txBody>
  </p:sp>`;
}

function makeMasterXml(extraShape = ""): string {
  return `<p:sldMaster><p:cSld><p:spTree>
    ${makeShapeXml(99, 254000, 254000, "<a:lstStyle/><a:p><a:r><a:t>MasterBrand</a:t></a:r></a:p>")}
    ${extraShape}
  </p:spTree></p:cSld>
  <p:txStyles><p:bodyStyle><a:lvl1pPr><a:defRPr sz="1600"/></a:lvl1pPr></p:bodyStyle></p:txStyles>
  </p:sldMaster>`;
}

function makeLayoutXml(extraShape = ""): string {
  return `<p:sldLayout><p:cSld><p:spTree>
    ${makeShapeXml(88, 254000, 3810000, "<a:lstStyle/><a:p><a:r><a:t>LayoutBadge</a:t></a:r></a:p>")}
    ${extraShape}
  </p:spTree></p:cSld></p:sldLayout>`;
}

function makeSlideXml(shapes: string, bgHex?: string): string {
  const bg = bgHex
    ? `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill></p:bgPr></p:bg>`
    : "";
  return `<p:sld><p:cSld>${bg}<p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`;
}

function makePresentationZip(
  slideDefs: Array<{
    xml: string;
    layout: string;
    media?: Array<{ rId: string; target: string }>;
  }>,
  layouts: Record<string, { xml: string; master: string }>,
  masters: Record<string, { xml: string; theme: string }>,
  themes: Record<string, string>,
  extraFiles: Array<{ name: string; data: Uint8Array }> = [],
): Uint8Array {
  const files: Array<{ name: string; data: Uint8Array }> = [
    {
      name: "ppt/presentation.xml",
      data: enc.encode(
        `<p:presentation firstSlideNum="1"><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst>${slideDefs
          .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`)
          .join("")}</p:sldIdLst></p:presentation>`,
      ),
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data: enc.encode(
        `<Relationships>${slideDefs
          .map((_, i) => `<Relationship Id="rId${i + 1}" Target="slides/slide${i + 1}.xml"/>`)
          .join("")}</Relationships>`,
      ),
    },
  ];
  for (let i = 0; i < slideDefs.length; i++) {
    const def = slideDefs[i];
    if (!def) continue;
    files.push({ name: `ppt/slides/slide${i + 1}.xml`, data: enc.encode(def.xml) });
    const mediaRels = (def.media ?? [])
      .map((m) => `<Relationship Id="${m.rId}" Target="../media/${m.target}"/>`)
      .join("");
    files.push({
      name: `ppt/slides/_rels/slide${i + 1}.xml.rels`,
      data: enc.encode(
        `<Relationships><Relationship Id="rIdL" Target="../slideLayouts/${def.layout}"/>${mediaRels}</Relationships>`,
      ),
    });
  }
  for (const [name, l] of Object.entries(layouts)) {
    files.push({ name: `ppt/slideLayouts/${name}`, data: enc.encode(l.xml) });
    files.push({
      name: `ppt/slideLayouts/_rels/${name}.rels`,
      data: enc.encode(
        `<Relationships><Relationship Id="rIdM" Target="../slideMasters/${l.master}"/></Relationships>`,
      ),
    });
  }
  for (const [name, m] of Object.entries(masters)) {
    files.push({ name: `ppt/slideMasters/${name}`, data: enc.encode(m.xml) });
    files.push({
      name: `ppt/slideMasters/_rels/${name}.xml.rels`,
      data: enc.encode(
        `<Relationships><Relationship Id="rIdT" Target="../theme/${m.theme}"/></Relationships>`,
      ),
    });
  }
  for (const [name, xml] of Object.entries(themes)) {
    files.push({ name: `ppt/theme/${name}`, data: enc.encode(xml) });
  }
  files.push(...extraFiles);
  return buildStoredZip(files);
}

function makeFakeSlideWithMedia(mediaPaths: string[]): PptxSlide {
  return {
    slideIndex: 0,
    title: "MediaSlide",
    backgroundColor: "#ffffff",
    textBoxes: [],
    images: mediaPaths.map((mediaPath, i) => ({
      x: i * 10,
      y: 0,
      width: 10,
      height: 10,
      mediaPath,
    })),
    tables: [],
  };
}

describe("Phase 102-5 #1728: PPTX list style / master / layout caching & shape cap", () => {
  it("parses each shape's a:lstStyle exactly once across many paragraphs while preserving styles and fontRefColor precedence", async () => {
    const lstStyle = `<a:lstStyle>
      <a:lvl1pPr><a:buAutoNum type="arabicPeriod"/><a:defRPr sz="1800" b="1"><a:solidFill><a:srgbClr val="1D4ED8"/></a:solidFill></a:defRPr></a:lvl1pPr>
      <a:lvl2pPr><a:buChar char="▪"/><a:defRPr sz="1400" i="1"/></a:lvl2pPr>
      <a:lvl3pPr><a:buNone/><a:defRPr sz="1200"/></a:lvl3pPr>
    </a:lstStyle>`;
    const paragraphs = Array.from({ length: 24 }, (_, i) => {
      const lvl = i % 3;
      return `<a:p><a:pPr lvl="${lvl}"/><a:r><a:t>Item ${i + 1}</a:t></a:r></a:p>`;
    }).join("");
    const shape1 = makeShapeXml(1, 0, 0, `${lstStyle}${paragraphs}`, { fontRefColor: "DC2626" });
    const shape2 = makeShapeXml(
      2,
      0,
      1500000,
      `<a:lstStyle><a:lvl1pPr><a:defRPr sz="1500"/></a:lvl1pPr></a:lstStyle><a:p><a:r><a:t>A</a:t></a:r></a:p><a:p><a:r><a:t>B</a:t></a:r></a:p>`,
      { fontRefColor: "059669" },
    );
    const shape3 = makeShapeXml(3, 0, 3000000, `<a:p><a:r><a:t>No lstStyle</a:t></a:r></a:p>`, {
      fontRefColor: "7C3AED",
    });

    const zip = makePresentationZip(
      [{ xml: makeSlideXml(`${shape1}${shape2}${shape3}`), layout: "slideLayout1.xml" }],
      { "slideLayout1.xml": { xml: makeLayoutXml(), master: "slideMaster1.xml" } },
      { "slideMaster1.xml": { xml: makeMasterXml(), theme: "theme1.xml" } },
      { "theme1.xml": makeThemeXml("2563EB") },
    );

    const stats = createPptxParseStats();
    const parsed = await parsePptxArchive(zip, "lst-once.pptx", false, { stats });

    // Only shapes 1 and 2 have <a:lstStyle>; shape 1 has 24 paragraphs, shape 2 has 2 paragraphs.
    expect(stats.shapeLstStyleParses).toBe(2);
    const own1 = parsed.slides[0]?.textBoxes.find((b) =>
      b.paragraphs.some((p) => p.text === "Item 1"),
    );
    expect(own1?.paragraphs[0]?.color).toBe("#1d4ed8");
    expect(own1?.paragraphs[0]?.fontSize).toBe(18);
    expect(own1?.paragraphs[0]?.bold).toBe(true);
    expect(own1?.paragraphs[0]?.listMarker).toBe("1.");
    // Level 2 has no color in lstStyle, so fontRefColor (#dc2626) applies.
    expect(own1?.paragraphs[1]?.color).toBe("#dc2626");
    expect(own1?.paragraphs[1]?.listMarker).toBe("▪");
    // Level 3 explicitly sets buNone.
    expect(own1?.paragraphs[2]?.listMarker).toBeUndefined();
    const own2 = parsed.slides[0]?.textBoxes.find((b) => b.paragraphs.some((p) => p.text === "A"));
    expect(own2?.paragraphs[0]?.color).toBe("#059669");
  });

  it("caches and reuses master, layout, theme, styleCascade, and walked ancestor elements across slides", async () => {
    const zip = makePresentationZip(
      [
        {
          xml: makeSlideXml(makeShapeXml(1, 0, 0, "<a:p><a:r><a:t>S1</a:t></a:r></a:p>")),
          layout: "slideLayout1.xml",
        },
        {
          xml: makeSlideXml(makeShapeXml(1, 0, 0, "<a:p><a:r><a:t>S2</a:t></a:r></a:p>")),
          layout: "slideLayout1.xml",
        },
        {
          xml: makeSlideXml(makeShapeXml(1, 0, 0, "<a:p><a:r><a:t>S3</a:t></a:r></a:p>")),
          layout: "slideLayout1.xml",
        },
        {
          xml: makeSlideXml(makeShapeXml(1, 0, 0, "<a:p><a:r><a:t>S4</a:t></a:r></a:p>")),
          layout: "slideLayout1.xml",
        },
        {
          xml: makeSlideXml(makeShapeXml(1, 0, 0, "<a:p><a:r><a:t>S5</a:t></a:r></a:p>")),
          layout: "slideLayout2.xml",
        },
        {
          xml: makeSlideXml(makeShapeXml(1, 0, 0, "<a:p><a:r><a:t>S6</a:t></a:r></a:p>")),
          layout: "slideLayout2.xml",
        },
      ],
      {
        "slideLayout1.xml": { xml: makeLayoutXml(), master: "slideMaster1.xml" },
        "slideLayout2.xml": { xml: makeLayoutXml(), master: "slideMaster2.xml" },
      },
      {
        "slideMaster1.xml": { xml: makeMasterXml(), theme: "theme1.xml" },
        "slideMaster2.xml": { xml: makeMasterXml(), theme: "theme2.xml" },
      },
      {
        "theme1.xml": makeThemeXml("2563EB"),
        "theme2.xml": makeThemeXml("DC2626"),
      },
    );

    const stats = createPptxParseStats();
    const parsed = await parsePptxArchive(zip, "shared-ancestors.pptx", false, { stats });
    expect(parsed.slides).toHaveLength(6);
    expect(stats.masterXmlParses).toBe(2);
    expect(stats.layoutXmlParses).toBe(2);
    expect(stats.themeParses).toBe(2);
    expect(stats.styleCascadeBuilds).toBe(2);
    expect(stats.masterShapeWalks).toBe(2);
    expect(stats.masterShapeCacheHits).toBe(4);
    expect(stats.layoutShapeWalks).toBe(2);
    expect(stats.layoutShapeCacheHits).toBe(4);
    expect(stats.totalShapes).toBe(18);
  });

  it("preserves per-slide distinct colors, auto-numbering, and master slidenum fields", async () => {
    const slideNumShape = makeShapeXml(
      77,
      7000000,
      4200000,
      `<a:p><a:fld id="{1}" type="slidenum"><a:t>#</a:t></a:fld></a:p>`,
    );
    const makeColoredNumberedSlide = (
      bgHex: string,
      colorHex: string,
      autoType: string,
      prefix: string,
    ) =>
      makeSlideXml(
        makeShapeXml(
          1,
          500000,
          500000,
          `<a:p><a:pPr><a:buAutoNum type="${autoType}"/></a:pPr><a:r><a:rPr sz="1600"><a:solidFill><a:srgbClr val="${colorHex}"/></a:solidFill></a:rPr><a:t>${prefix} One</a:t></a:r></a:p>
           <a:p><a:pPr><a:buAutoNum type="${autoType}"/></a:pPr><a:r><a:rPr sz="1600"><a:solidFill><a:srgbClr val="${colorHex}"/></a:solidFill></a:rPr><a:t>${prefix} Two</a:t></a:r></a:p>`,
        ),
        bgHex,
      );

    const zip = makePresentationZip(
      [
        {
          xml: makeColoredNumberedSlide("EFF6FF", "1D4ED8", "arabicPeriod", "S1"),
          layout: "slideLayout1.xml",
        },
        {
          xml: makeColoredNumberedSlide("FEF3C7", "B45309", "arabicPeriod", "S2"),
          layout: "slideLayout1.xml",
        },
        {
          xml: makeColoredNumberedSlide("ECFDF5", "047857", "alphaLcParenR", "S3"),
          layout: "slideLayout1.xml",
        },
      ],
      { "slideLayout1.xml": { xml: makeLayoutXml(), master: "slideMaster1.xml" } },
      { "slideMaster1.xml": { xml: makeMasterXml(slideNumShape), theme: "theme1.xml" } },
      { "theme1.xml": makeThemeXml("2563EB") },
    );

    const stats = createPptxParseStats();
    const parsed = await parsePptxArchive(zip, "colors-and-nums.pptx", false, { stats });
    expect(stats.masterXmlParses).toBe(1);
    expect(stats.layoutXmlParses).toBe(1);
    expect(stats.themeParses).toBe(1);
    expect(stats.styleCascadeBuilds).toBe(1);
    // Layout has no slidenum field -> walked once and reused twice.
    expect(stats.layoutShapeWalks).toBe(1);
    expect(stats.layoutShapeCacheHits).toBe(2);

    const [s1, s2, s3] = parsed.slides;
    expect(s1?.backgroundColor).toBe("#eff6ff");
    expect(s2?.backgroundColor).toBe("#fef3c7");
    expect(s3?.backgroundColor).toBe("#ecfdf5");

    const texts = (s: PptxSlide | undefined) =>
      s?.textBoxes.flatMap((b) => b.paragraphs.map((p) => p.text)) ?? [];
    expect(texts(s1)).toContain("1");
    expect(texts(s2)).toContain("2");
    expect(texts(s3)).toContain("3");

    const own = (s: PptxSlide | undefined, marker: string) =>
      s?.textBoxes.find((b) => b.paragraphs.some((p) => p.text.startsWith(marker)));
    expect(own(s1, "S1")?.paragraphs.map((p) => [p.listMarker, p.color])).toEqual([
      ["1.", "#1d4ed8"],
      ["2.", "#1d4ed8"],
    ]);
    expect(own(s2, "S2")?.paragraphs.map((p) => [p.listMarker, p.color])).toEqual([
      ["1.", "#b45309"],
      ["2.", "#b45309"],
    ]);
    expect(own(s3, "S3")?.paragraphs.map((p) => [p.listMarker, p.color])).toEqual([
      ["a)", "#047857"],
      ["b)", "#047857"],
    ]);
  });

  it("enforces total document shape count cap (single slide, multi-slide, group bomb, and cached master shapes) with VellumError", async () => {
    expect(PPTX_MAX_SHAPES).toBe(20_000);

    const manyShapes = Array.from({ length: 12 }, (_, i) =>
      makeShapeXml(i + 1, 0, i * 10000, `<a:p><a:r><a:t>X${i}</a:t></a:r></a:p>`),
    ).join("");
    const multiSlideZip = makePresentationZip(
      [
        { xml: makeSlideXml(manyShapes), layout: "slideLayout1.xml" },
        { xml: makeSlideXml(manyShapes), layout: "slideLayout1.xml" },
      ],
      { "slideLayout1.xml": { xml: makeLayoutXml(), master: "slideMaster1.xml" } },
      { "slideMaster1.xml": { xml: makeMasterXml(), theme: "theme1.xml" } },
      { "theme1.xml": makeThemeXml("2563EB") },
    );

    // Each slide has 12 own + 1 master + 1 layout = 14 shapes (total 28).
    await expect(
      parsePptxArchive(multiSlideZip, "cap-multi.pptx", false, { maxShapes: 20 }),
    ).rejects.toMatchObject({ name: "VellumError", code: "DOCUMENT_OPEN_FAILED" });

    // Cached master/layout shapes still count across slides.
    const cachedOnlyZip = makePresentationZip(
      Array.from({ length: 6 }, () => ({
        xml: makeSlideXml(makeShapeXml(1, 0, 0, "<a:p><a:r><a:t>S</a:t></a:r></a:p>")),
        layout: "slideLayout1.xml",
      })),
      { "slideLayout1.xml": { xml: makeLayoutXml(), master: "slideMaster1.xml" } },
      { "slideMaster1.xml": { xml: makeMasterXml(), theme: "theme1.xml" } },
      { "theme1.xml": makeThemeXml("2563EB") },
    );
    await expect(
      parsePptxArchive(cachedOnlyZip, "cap-cached.pptx", false, { maxShapes: 10 }),
    ).rejects.toBeInstanceOf(VellumError);

    // Empty nested group bomb still triggers VellumError.
    const groupBomb = `<p:grpSp><p:grpSpPr/></p:grpSp>`.repeat(15);
    const groupZip = makePresentationZip(
      [{ xml: makeSlideXml(groupBomb), layout: "slideLayout1.xml" }],
      { "slideLayout1.xml": { xml: makeLayoutXml(), master: "slideMaster1.xml" } },
      { "slideMaster1.xml": { xml: makeMasterXml(), theme: "theme1.xml" } },
      { "theme1.xml": makeThemeXml("2563EB") },
    );
    await expect(
      parsePptxArchive(groupZip, "group-bomb.pptx", false, { maxShapes: 12 }),
    ).rejects.toMatchObject({ name: "VellumError", code: "DOCUMENT_OPEN_FAILED" });
  });
});

describe("Phase 102-5 #1725: PPTX skipped media uncompressed size accounting", () => {
  it("deducts skipped oversized stored media from total budget and throws VellumError when exceeded", async () => {
    const big1 = new Uint8Array(600).fill(0x41);
    const big2 = new Uint8Array(600).fill(0x42);
    const zip = buildCustomZip([
      { name: "ppt/media/big1.png", method: 0, payload: big1, declaredUncompressedSize: 16 },
      { name: "ppt/media/big2.png", method: 0, payload: big2, declaredUncompressedSize: 16 },
    ]);
    const entries = listZipEntries(zip);
    const slides = [makeFakeSlideWithMedia(["ppt/media/big1.png", "ppt/media/big2.png"])];

    // Single skipped item fits within total budget (1000 >= 600): warns and opens cleanly.
    const singleBudget = createZipReadBudget(1000);
    const singleRes = await loadReferencedMedia(
      zip,
      entries,
      [makeFakeSlideWithMedia(["ppt/media/big1.png"])],
      singleBudget,
      { maxEntryBytes: 300, maxTotalBytes: 1000 },
    );
    expect(singleBudget.remainingBytes).toBe(400);
    expect(singleRes.warnings.some((w) => w.includes('Skipped media "ppt/media/big1.png"'))).toBe(
      true,
    );

    // Two skipped items (600 + 600 = 1200 > 1000) must stop with VellumError.
    const totalBudget = createZipReadBudget(1000);
    await expect(
      loadReferencedMedia(zip, entries, slides, totalBudget, {
        maxEntryBytes: 300,
        maxTotalBytes: 1000,
      }),
    ).rejects.toMatchObject({ name: "VellumError", code: "DOCUMENT_OPEN_FAILED" });
    expect(totalBudget.remainingBytes).toBe(0);
  });

  it("charges spoofed-header deflate media skipped for entry limit against total budget and stops immediately", async () => {
    const raw = new Uint8Array(500).fill(0x5a);
    const deflated = await deflateRaw(raw);
    const crc = crc32(raw);
    const zip = buildCustomZip([
      { name: "ppt/media/d1.png", method: 8, payload: deflated, declaredUncompressedSize: 8, crc },
      { name: "ppt/media/d2.png", method: 8, payload: deflated, declaredUncompressedSize: 8, crc },
      { name: "ppt/media/d3.png", method: 8, payload: deflated, declaredUncompressedSize: 8, crc },
    ]);
    const entries = listZipEntries(zip);
    const slides = [
      makeFakeSlideWithMedia(["ppt/media/d1.png", "ppt/media/d2.png", "ppt/media/d3.png"]),
    ];

    // maxEntryBytes=200 => each skipped deflate consumes >= 201 bytes.
    // budget=500 => d1 leaves 299, d2 leaves 98, d3 hits total budget (< 201) and throws!
    const budget = createZipReadBudget(500);
    await expect(
      loadReferencedMedia(zip, entries, slides, budget, {
        maxEntryBytes: 200,
        maxTotalBytes: 500,
      }),
    ).rejects.toMatchObject({ name: "VellumError", code: "DOCUMENT_OPEN_FAILED" });
    expect(budget.remainingBytes).toBe(0);
  });

  it("charges corrupt deflate media's emitted bytes against total budget while keeping its warning", async () => {
    const prefix = new Uint8Array(400).fill(0x33);
    const valid = await deflateRaw(prefix);
    // Append garbage bytes to corrupt the deflate stream after emitting bytes.
    const corrupt = new Uint8Array(valid.length + 8);
    corrupt.set(valid);
    corrupt.set([0xff, 0xff, 0xff, 0x00, 0xaa, 0xbb, 0xcc, 0xdd], valid.length);
    const tail = new Uint8Array(300).fill(0x44);

    const zip = buildCustomZip([
      { name: "ppt/media/bad.png", method: 8, payload: corrupt, declaredUncompressedSize: 16 },
      { name: "ppt/media/ok.png", method: 0, payload: tail, declaredUncompressedSize: 300 },
    ]);
    const entries = listZipEntries(zip);
    // Only the corrupt entry: emits warning and deducts bytes read.
    const b1 = createZipReadBudget(600);
    const r1 = await loadReferencedMedia(
      zip,
      entries,
      [makeFakeSlideWithMedia(["ppt/media/bad.png"])],
      b1,
      { maxEntryBytes: 500, maxTotalBytes: 600 },
    );
    expect(r1.warnings.some((w) => w.includes('Skipped media "ppt/media/bad.png"'))).toBe(true);
    expect(b1.remainingBytes).toBeLessThan(600);

    // Corrupt (~400B) + valid (300B) > 600B => must throw VellumError when reading ok.png!
    const b2 = createZipReadBudget(600);
    await expect(
      loadReferencedMedia(
        zip,
        entries,
        [makeFakeSlideWithMedia(["ppt/media/bad.png", "ppt/media/ok.png"])],
        b2,
        { maxEntryBytes: 500, maxTotalBytes: 600 },
      ),
    ).rejects.toMatchObject({ name: "VellumError", code: "DOCUMENT_OPEN_FAILED" });
  });

  it("keeps opening a valid presentation containing one large media item", async () => {
    // 1x1 valid PNG repeated/padded safely under ZIP_MAX_ENTRY_BYTES (e.g., 2 MB image).
    const largeValidPng = new Uint8Array(2 * 1024 * 1024);
    largeValidPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(largeValidPng.byteLength).toBeLessThan(ZIP_MAX_ENTRY_BYTES);
    expect(largeValidPng.byteLength).toBeLessThan(ZIP_MAX_TOTAL_BYTES);

    const picShape = `<p:pic>
      <p:nvPicPr><p:cNvPr id="5" name="Big"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
      <p:blipFill><a:blip r:embed="rImg1"/></p:blipFill>
      <p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm></p:spPr>
    </p:pic>`;
    const zip = makePresentationZip(
      [
        {
          xml: makeSlideXml(picShape),
          layout: "slideLayout1.xml",
          media: [{ rId: "rImg1", target: "large.png" }],
        },
      ],
      { "slideLayout1.xml": { xml: makeLayoutXml(), master: "slideMaster1.xml" } },
      { "slideMaster1.xml": { xml: makeMasterXml(), theme: "theme1.xml" } },
      { "theme1.xml": makeThemeXml("2563EB") },
      [{ name: "ppt/media/large.png", data: largeValidPng }],
    );

    const parsed = await parsePptxArchive(zip, "one-large-media.pptx");
    expect(parsed.slides).toHaveLength(1);
    expect(parsed.media.get("ppt/media/large.png")?.byteLength).toBe(largeValidPng.byteLength);
    expect(parsed.warnings).toBeUndefined();
  });

  it("preserves OFFICE_FALLBACK_LIMIT when fallback limits are exceeded", async () => {
    const big = new Uint8Array(600).fill(0x55);
    const zip = buildCustomZip([
      { name: "ppt/media/fb.png", method: 0, payload: big, declaredUncompressedSize: 600 },
    ]);
    const entries = listZipEntries(zip);
    const budget = createZipReadBudget(300);
    budget.useFallbackLimits = true;
    await expect(
      loadReferencedMedia(zip, entries, [makeFakeSlideWithMedia(["ppt/media/fb.png"])], budget),
    ).rejects.toMatchObject({ name: "VellumError", code: "OFFICE_FALLBACK_LIMIT" });
  });
});
