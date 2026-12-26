import { describe, expect, it } from "vitest";
import { IfcBimDocumentAdapter, parseIfcStepDocument } from "../src/adapters/cad-bim-formats.js";
import { EmailDocumentAdapter, parseEmailBytes } from "../src/adapters/email-adapter.js";
import { documentWarnings } from "../src/document-warnings.js";

const encoder = new TextEncoder();
const wall = "#1=IFCWALL('w1',$,'Wall (A)',$,$,$,$,$);";
const header = "ISO-10303-21;\nHEADER;\nFILE_NAME('sample.ifc');\nENDSEC;\nDATA;\n";
const footer = "\nENDSEC;\nEND-ISO-10303-21;";

function ifc(text: string) {
  return { fileName: "sample.ifc", mimeType: "model/ifc", bytes: encoder.encode(header + text) };
}

describe("partial IFC models (#1300)", () => {
  it.each([
    "#2=IFCSLAB",
    "#2=IFCSLAB;",
    `#2=IFCSLAB${footer}`,
    "#2=IFCSLAB('s1',$,'Slab'",
    "#2=IFCSLAB('s1',$,'Unclosed name);",
  ])("reports the interrupted statement, keeping all preceding entities (%#)", async (tail) => {
    const adapter = new IfcBimDocumentAdapter();
    const info = await adapter.load(ifc(`${wall}\n${tail}`), {});
    expect(info.warnings).toEqual([documentWarnings.ifcEntity]);
    expect(adapter.getDocument()?.warnings).toEqual(info.warnings);
    expect((await adapter.getPageText(0)).fullText).toBe("#1 IFCWALL Wall (A)");
    const restored = await adapter.load(ifc(wall + footer), {});
    expect(restored.warnings).toBeUndefined();
  });

  it("skips incomplete entity headers and keeps subsequent complete entities", async () => {
    const adapter = new IfcBimDocumentAdapter();
    const source = ifc(
      [wall, "#2=IFCSLAB;", "#3=IFCBEAM", "#4=IFCDOOR('d1',$,'Door A');", footer].join("\n"),
    );
    const info = await adapter.load(source, {});
    expect(info.warnings).toEqual([documentWarnings.ifcEntity]);
    expect(adapter.getDocument()?.entities.map(({ id }) => id)).toEqual([1, 4]);
    expect((await adapter.getPageText(0)).fullText).toContain("#4 IFCDOOR Door A");
  });

  it("keeps known schema counts and never puts arbitrary identifiers into diagnostics", async () => {
    const source = ifc(
      [
        wall,
        "#2=IFCROOF('r1',$,'Roof');",
        "#3=IFCEXAMPLE_IDENTIFIER('example');",
        "#4=CUSTOM_IDENTIFIER('other');",
        "#5=IFCSLAB('s1'",
      ].join("\n"),
    );
    const info = await new IfcBimDocumentAdapter().load(source, {});
    expect(info.warnings).toEqual([
      documentWarnings.ifcEntity,
      "Unsupported IFC entity IFCROOF: 1",
      "Unsupported IFC entity: 2",
    ]);
  });

  it("accepts balanced placement tuples and escaped quotes without warnings", () => {
    const doc = parseIfcStepDocument(
      `${header}#1=IFCCARTESIANPOINT((1.,2.,3.));\n#2=IFCDOOR('d',$,'A''s ) door');${footer}`,
    );
    expect(doc.entities[0]?.name).toBe("A's ) door");
    expect(doc.warnings).toBeUndefined();
  });
});

function eml(body: string) {
  const headers = ["Subject: Example", "From: sample@example.invalid", "MIME-Version: 1.0"];
  return {
    fileName: "sample.eml",
    mimeType: "message/rfc822",
    bytes: encoder.encode([...headers, body].join("\r\n")),
  };
}

function multipart(boundary: string, parts: string[], closed = true, mode = "mixed") {
  return [
    `Content-Type: multipart/${mode}; boundary="${boundary}"`,
    "",
    ...parts.flatMap((part) => [`--${boundary}`, part]),
    ...(closed ? [`--${boundary}--`] : []),
  ].join("\r\n");
}

function nested(count: number) {
  let body = "Content-Type: text/plain\r\n\r\nInner text";
  for (let i = 0; i < count; i++) {
    body = multipart(`depth-${i}`, [body], true, i % 2 ? "alternative" : "mixed");
  }
  return body;
}

const plain = "Content-Type: text/plain\r\n\r\nReadable";
const attachment =
  'Content-Type: text/plain\r\nContent-Disposition: attachment; filename="example.txt"\r\n\r\nFile';

describe("partial MIME emails (#1300)", () => {
  it("warns once for multiple skipped parts, retains siblings and accepts the exact limit", async () => {
    const adapter = new EmailDocumentAdapter({ hideAddressHeaders: true });
    const source = eml(multipart("outer", [nested(10), plain, nested(10), attachment]));
    const info = await adapter.load(source, {});
    expect(info.warnings).toEqual([documentWarnings.emailDepth]);
    expect(parseEmailBytes(source.bytes).bodyText).toBe("Readable");
    const { fullText } = await adapter.getPageText(0);
    expect(fullText).toContain("example.txt");
    expect(fullText).not.toContain("Inner text");
    expect(fullText).not.toContain("sample@example.invalid");
    expect((await adapter.load(eml(nested(10)), {})).warnings).toBeUndefined();
    expect((await adapter.getPageText(0)).fullText).toContain("Inner text");
  });

  it("keeps the last readable part and attachment when the closing delimiter is missing", async () => {
    const source = eml(multipart("part", [attachment, plain], false));
    const parsed = parseEmailBytes(source.bytes);
    expect(parsed.warnings).toEqual([documentWarnings.emailIncomplete]);
    expect(parsed.bodyText).toBe("Readable");
    expect(parsed.attachments).toMatchObject([{ filename: "example.txt" }]);
    const info = await new EmailDocumentAdapter().load(source, {});
    expect(info.warnings).toEqual(parsed.warnings);
  });

  it("propagates nested incomplete alternatives and keeps distinct warning types", () => {
    const inner = multipart("sub", [plain], false, "alternative");
    const source = eml(multipart("outer", [inner, inner, nested(10)]));
    const parsed = parseEmailBytes(source.bytes);
    expect(parsed.bodyText).toContain("Readable");
    expect(parsed.warnings).toEqual([
      documentWarnings.emailIncomplete,
      documentWarnings.emailDepth,
    ]);
  });

  it.each([
    "Content-Type: multipart/mixed\r\n\r\nExample",
    "Content-Type: multipart/mixed; boundary=sample\r\n\r\nExample --sample--",
  ])("flags a missing multipart boundary (%#)", (part) => {
    expect(parseEmailBytes(eml(part).bytes).warnings).toEqual([documentWarnings.emailIncomplete]);
  });

  it("recognizes complete quoted boundaries, optional whitespace and an epilogue", () => {
    const body = multipart("sample part", [`${plain} --sample part--`]);
    const parsed = parseEmailBytes(eml(`${body} \t\r\nEpilogue`).bytes);
    expect(parsed.warnings).toBeUndefined();
    expect(parsed.bodyText).toBe("Readable --sample part--");
  });
});
