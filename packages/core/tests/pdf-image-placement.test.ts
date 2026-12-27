import { deflateSync, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { optimizePdfBytes, optimizePdfBytesAsync } from "../src/index.js";
import { attachmentDictionary, attachmentFields } from "../src/pdf-attachment-values.js";
import { formatClassicXref, readClassicSource } from "../src/pdf-classic-xref.js";
import { downsampleImageXObjects } from "../src/pdf-image-optimize.js";
import { type ParsedIndirectObject, splitObjectStream } from "../src/pdf-object-parser.js";
import { decodeRawLatin1, encodeRawLatin1 } from "../src/pdf-raw-latin1.js";

interface Sheet {
  content: string | string[];
  compressed?: boolean;
  names?: string;
  indirectResources?: boolean;
  alternateKey?: boolean;
}

const caption = "(Sample  image at 100% /Length 24)";
const primary = { id: 3, gray: 70 };
const secondary = { id: 5, gray: 180 };

function draw(side: number, name = "Photo") {
  return `q ${side} 0 0 ${side} 12 12 cm /${name} Do Q`;
}

// Each image has a separate indirect byte count. Content streams may be
// compressed independently of the 120 × 120 grayscale samples they draw.
function sample(sheets: Sheet[], images = [primary]) {
  const bodies = ["<< /Type /Catalog /Pages 2 0 R >>", ""];
  const generations = new Map<number, number>();
  function add(body: string, generation = 0) {
    const id = bodies.push(body);
    generations.set(id, generation);
    return `${id} ${generation} R`;
  }
  for (const { id, gray } of images) {
    const pixels = String.fromCharCode(gray).repeat(120 * 120);
    const dict = `/Type /XObject /Subtype /Image /Width 120 /Height 120 /ColorSpace /DeviceGray /BitsPerComponent 8 /Caption ${caption} /Length ${id + 1} 7 R`;
    add(`<< ${dict} >>\nstream\n${pixels}\nendstream`, 2);
    add(String(pixels.length), 7);
  }

  const programs = new Map<number, string>();
  const streams = new Map<string, string>();
  const kids = sheets.map(
    ({ content, compressed, names = "/Photo 3 2 R", indirectResources, alternateKey }) => {
      const refs = (Array.isArray(content) ? content : [content]).map((text) => {
        const filter = compressed ? "/Filter /FlateDecode " : "";
        const shared = streams.get(filter + text);
        if (shared) return shared;
        const data = compressed ? decodeRawLatin1(deflateSync(encodeRawLatin1(text))) : text;
        const lengthRef = add(String(data.length), 4);
        const stream = `<< ${filter}/Length ${lengthRef} >>\nstream\n${data}\nendstream`;
        const ref = add(stream, 3);
        streams.set(filter + text, ref);
        programs.set(bodies.length, text);
        return ref;
      });
      const contents = refs.length === 1 ? refs[0] : `[${refs.join(" ")}]`;
      const resources = `<< /XObject << ${names} >> >>`;
      const resourceValue = indirectResources ? add(resources) : resources;
      return add(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources ${resourceValue} ${alternateKey ? "/PieceInfo << /Contents (Notes) >> /Cont#65nts" : "/Contents"} ${contents} >>`,
      );
    },
  );
  bodies[1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.join(" ")}] >>`;

  let text = "%PDF-1.7\n%\xe2\xe3\xcf\xd3\n";
  const offsets = new Map<number, number>();
  for (const [index, body] of bodies.entries()) {
    const id = index + 1;
    offsets.set(id, text.length);
    text += `${id} ${generations.get(id) ?? 0} obj\n${body}\nendobj\n`;
  }
  const start = text.length;
  text += formatClassicXref(offsets, generations);
  text += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return { bytes: encodeRawLatin1(text), programs };
}

function readStream(objects: ParsedIndirectObject[], id: number, generation: number) {
  const obj = objects.find((entry) => entry.objectNumber === id);
  if (!obj) throw new Error("Missing optimized stream");
  expect(obj.generationNumber).toBe(generation);
  const dict = attachmentFields(attachmentDictionary(obj));
  // A stale generation and R after the replacement number is not a direct length.
  const length = dict.get("Length");
  expect(length).toMatch(/^\d+$/);
  const split = splitObjectStream(obj.bodyBytes, Number(length));
  if (!split) throw new Error("Incorrect optimized stream length");
  const encoded = obj.bodyBytes.subarray(split.dataStart, split.dataEnd);
  const data = dict.get("Filter") === "/FlateDecode" ? inflateSync(encoded) : encoded;
  return { dict, data };
}

function expectImage(objects: ParsedIndirectObject[], image: typeof primary, side: number) {
  const { dict, data } = readStream(objects, image.id, 2);
  expect(dict.get("Width")).toBe(String(side));
  expect(dict.get("Height")).toBe(String(side));
  expect(dict.get("Caption")).toBe(caption);
  expect(dict.get("Filter")).toBe("/FlateDecode");
  expect(data.length).toBe(side * side);
  expect(data.every((value) => value === image.gray)).toBe(true);
}

describe.each([
  { name: "optimizePdfBytes", optimize: optimizePdfBytes },
  { name: "optimizePdfBytesAsync", optimize: optimizePdfBytesAsync },
])("$name image placement at 150 dpi (#1434)", ({ optimize }) => {
  async function run(sheets: Sheet[], images = [primary]) {
    const { bytes, programs } = sample(sheets, images);
    const original = bytes.slice();
    const result = await optimize(bytes, { downsampleDpi: 150 });
    expect(bytes).toEqual(original);
    expect(result.downsampledImageCount).toBe(images.length);
    expect(result.optimizedSize).toBeLessThan(result.originalSize);
    const { objects } = readClassicSource(result.bytes);
    for (const [id, program] of programs) {
      const { data } = readStream(objects, id, 3);
      expect(decodeRawLatin1(data)).toBe(program);
    }
    return objects;
  }

  it.each([false, true])(
    "uses the 24 pt placement with compressed content = %s",
    async (compressed) => {
      const objects = await run([{ compressed, content: draw(24) }]);
      expectImage(objects, primary, 50);
    },
  );

  it("finds split operands inside a page with an escaped Contents key", async () => {
    const objects = await run([
      { content: draw(12) },
      {
        compressed: true,
        alternateKey: true,
        content: ["q 48 0 0 48 12 12 cm /Photo\n", "Do Q"],
      },
    ]);
    expectImage(objects, primary, 100);
  });

  it("uses the largest actual paint across repeated calls, aliases and pages", async () => {
    const objects = await run([
      { content: draw(12) },
      {
        names: "/Large 3 2 R /Small 3 2 R",
        content: [draw(12, "Small"), draw(36, "Large"), draw(24, "Small")].join("\n"),
        compressed: true,
      },
      { names: "/Preview 3 2 R", content: draw(24, "Preview") },
    ]);
    expectImage(objects, primary, 75);
  });

  it("resolves the same name to distinct images in each page's resources", async () => {
    const objects = await run(
      [
        { content: draw(24) },
        { content: draw(48), names: "/Photo 5 2 R", compressed: true, indirectResources: true },
      ],
      [primary, secondary],
    );
    expectImage(objects, primary, 50);
    expectImage(objects, secondary, 100);
  });

  it("concatenates a rotation with anisotropic scaling and restores q/Q across streams", async () => {
    // The rotated axes are 8 × 3 and 12 × 2 pt. Restoring the outer matrix
    // leaves the second placement at just 8 × 12 pt.
    const objects = await run([
      {
        compressed: true,
        content: [
          "q 2 0 0 3 12 12 cm q\n",
          "0 8 -12 0 24 0 cm /Photo Do Q\n",
          "4 0 0 4 30 0 cm /Photo Do Q",
        ],
      },
    ]);
    expectImage(objects, primary, 50);
  });

  it("replays repeated Contents references under each page's matrix and resources", async () => {
    const scale = "2 0 0 2 0 0 cm\n";
    const paint = draw(12);
    const objects = await run(
      [
        { compressed: true, content: [scale, paint] },
        { compressed: true, content: [scale, scale, paint], names: "/Photo 5 2 R" },
      ],
      [primary, secondary],
    );
    expectImage(objects, primary, 50);
    expectImage(objects, secondary, 100);
  });

  it("preserves original strings and comments without treating their text as a placement", async () => {
    const content = [
      `% Drawing example: ${draw(72)}`,
      `/Span << /ActualText (${draw(48)}) >> BDC`,
      draw(24),
      "EMC",
    ].join("\n");
    const objects = await run([{ content, compressed: true }]);
    expectImage(objects, primary, 50);
  });
});

it("writes a direct /Length when called on the original indirect image objects", () => {
  const { bytes } = sample([{ content: draw(24), compressed: true }]);
  const source = readClassicSource(bytes).objects;
  const result = downsampleImageXObjects(source, 150);
  expect(result.downsampledImageCount).toBe(1);
  expectImage(result.objects, primary, 50);
  expect(attachmentDictionary(source[2])).toContain("/Length 4 7 R");
});

it("uses page units and a nested Form matrix with the Form's own resources", () => {
  const { bytes } = sample([
    { content: draw(4, "Panel"), names: "/Panel 8 0 R", compressed: true },
  ]);
  const { objects } = readClassicSource(bytes);
  const page = objects[6];
  page.bodyBytes = encodeRawLatin1(
    decodeRawLatin1(page.bodyBytes).replace("/Type /Page", "/Type /Page /UserUnit 2"),
  );
  const content = decodeRawLatin1(deflateSync(encodeRawLatin1("q /Photo Do Q")));
  objects.push({
    objectNumber: 8,
    generationNumber: 0,
    bodyBytes: encodeRawLatin1(
      `<< /Type /XObject /Subtype /Form /BBox [0 0 1 1] /Matrix [3 0 0 3 0 0] /Resources << /XObject << /Photo 3 2 R >> >> /Filter /FlateDecode /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ),
  });
  const result = downsampleImageXObjects(objects, 150);
  expect(result.downsampledImageCount).toBe(1);
  expectImage(result.objects, primary, 50);
});

it("keeps the source image if any placement cannot be read", () => {
  const { bytes } = sample([{ content: draw(12) }, { content: draw(48), compressed: true }]);
  const { objects } = readClassicSource(bytes);
  const pageStream = objects.find((obj) => attachmentDictionary(obj).includes("/FlateDecode"));
  if (!pageStream) throw new Error("Missing compressed drawing");
  pageStream.bodyBytes = encodeRawLatin1(
    decodeRawLatin1(pageStream.bodyBytes).replace("/FlateDecode", "/LZWDecode"),
  );
  const result = downsampleImageXObjects(objects, 72);
  expect(result.downsampledImageCount).toBe(0);
  expect(result.objects[2]).toBe(objects[2]);
});
