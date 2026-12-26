import { SaxesParser, type SaxesTagNS } from "saxes";
import { describe, expect, it } from "vitest";
import { sanitizeDocumentSvgExternalRefs } from "../src/document-resource-policy.js";

const SVG = "http://www.w3.org/2000/svg";
const XLINK = "http://www.w3.org/1999/xlink";

/** Check XML semantics independently of attribute ordering and quoting. */
function cleanDrawing(input: string) {
  const output = sanitizeDocumentSvgExternalRefs(input);
  expect(output).not.toBe("");
  expect(sanitizeDocumentSvgExternalRefs(output)).toBe(output);
  const tags: SaxesTagNS[] = [];
  let text = "";
  const parser = new SaxesParser({ xmlns: true });
  parser.on("opentag", (tag) => tags.push(tag));
  parser.on("text", (value) => {
    text += value;
  });
  parser.write(output).close();
  expect(tags[0]?.local).toBe("svg");
  for (const tag of tags) expect(tag.uri).toBe(SVG);
  return {
    output,
    text: text.trim(),
    names: tags.map((tag) => tag.local),
    attribute: (name: string, key: string) =>
      tags.find((tag) => tag.local === name)?.attributes[key]?.value,
  };
}

describe("document SVG resources", () => {
  it("keeps geometry and decoded label text with ordinary XML formatting", () => {
    const drawing = cleanDrawing(`<?xml version="1.0"?>
      <svg xmlns='${SVG}' viewBox = '0 0 80 30'>
        <g transform="translate(2 1)">
          <rect x="1" y="2" width='70' height='26' fill='#456789'/>
          <path d='M 0 4 L 18 4' stroke="#112233"/>
          <text x="4" y="16">A &amp; B &lt; C &#xB7; &#54620;글</text>
        </g>
      </svg>`);
    expect(drawing.names).toEqual(["svg", "g", "rect", "path", "text"]);
    expect(drawing.attribute("svg", "viewBox")).toBe("0 0 80 30");
    expect(drawing.attribute("g", "transform")).toBe("translate(2 1)");
    expect(drawing.attribute("rect", "width")).toBe("70");
    expect(drawing.attribute("rect", "fill")).toBe("#456789");
    expect(drawing.attribute("path", "d")).toBe("M 0 4 L 18 4");
    expect(drawing.attribute("path", "stroke")).toBe("#112233");
    expect(drawing.text).toBe("A & B < C · 한글");
  });

  it.each([
    ["unqualified SVG", '<svg><circle id="local-ok" r="5"/><use href="#local-ok"/></svg>'],
    [
      "a multiline XLink reference",
      `<svg xmlns="${SVG}" xmlns:xlink="${XLINK}">
        <circle id='local-ok' r='5'/>
        <use
          xlink:href =
            '&#35;local-ok' />
      </svg>`,
    ],
    [
      "alternate namespace prefixes",
      `<s:svg xmlns:s='${SVG}' xmlns:ref='${XLINK}'>
        <s:circle id="local-ok" r="5"/>
        <s:use ref:href="#local-ok"/>
      </s:svg>`,
    ],
  ])("normalizes the local use reference in %s", (_, input) => {
    const drawing = cleanDrawing(input);
    expect(drawing.names).toEqual(["svg", "circle", "use"]);
    expect(drawing.attribute("circle", "id")).toBe("local-ok");
    expect(drawing.attribute("use", "href")).toBe("#local-ok");
    expect(drawing.output).not.toContain(":href");
  });

  it.each([
    ["PNG", "href", "data:image/png;base64,iVBORw0KGgo="],
    ["JPEG", "href", "data:image/jpeg;base64,/9j/2Q=="],
    ["WebP", "href", "data:image/webp;base64,UklGRgQAAABXRUJQ"],
    ["XLink PNG", "xlink:href", "data:image/png;base64,iVBORw0KGgo="],
  ])("preserves an inline %s image as an unqualified href", (_, name, uri) => {
    const drawing = cleanDrawing(`<svg xmlns="${SVG}" xmlns:xlink="${XLINK}">
      <image width="1" height="1" ${name} = '${uri}'/>
    </svg>`);
    expect(drawing.attribute("image", "href")).toBe(uri);
    expect(drawing.output).not.toContain(":href");
  });

  it("drops linked resources without losing the drawing or its local reference", () => {
    const drawing = cleanDrawing(`<svg xmlns="${SVG}" xmlns:xlink="${XLINK}">
      <image href="https://assets.invalid/cover.png"/>
      <image xlink:href =
        'https://assets.invalid/photo.jpeg'/>
      <use href="https://assets.invalid/icons.svg#symbol"/>
      <rect id="local-ok" width="4" height="3" fill="url(https://assets.invalid/paint.svg#blue)"/>
      <use href="#local-ok"/>
      <text>Caption</text>
    </svg>`);
    expect(drawing.output).not.toContain("assets.invalid");
    expect(drawing.output).not.toContain("url(");
    expect(drawing.output).toContain("#local-ok");
    expect(drawing.attribute("rect", "width")).toBe("4");
    expect(drawing.text).toBe("Caption");
  });

  it("omits stylesheets, inline styles, classes and unrecognized drawing extensions", () => {
    const drawing = cleanDrawing(`<svg xmlns="${SVG}" xmlns:extra="urn:example:diagram">
      <style>.label { fill: url(https://palette.invalid/color.svg#ink); }</style>
      <extra:legend/>
      <preview/>
      <text class="label" style='font-size: 14px' data-layout="stacked" x="8">Key</text>
      <circle r="3" style="fill: url(https://palette.invalid/color.svg#dot)" />
    </svg>`);
    expect(drawing.names).toEqual(["svg", "text", "circle"]);
    expect(drawing.attribute("text", "x")).toBe("8");
    expect(drawing.attribute("text", "class")).toBeUndefined();
    expect(drawing.attribute("text", "style")).toBeUndefined();
    expect(drawing.attribute("text", "data-layout")).toBeUndefined();
    expect(drawing.attribute("circle", "style")).toBeUndefined();
    expect(drawing.output).not.toContain("palette.invalid");
    expect(drawing.text).toBe("Key");
  });

  it.each([
    ["unfinished document", '<svg><circle r="4"/>'],
    ["mismatched closing tags", "<svg><g><text>Title</text></svg>"],
    ["document type declaration", `<!DOCTYPE svg><svg xmlns="${SVG}"><text>Title</text></svg>`],
  ])("returns no partial drawing for a %s", (_, input) => {
    expect(sanitizeDocumentSvgExternalRefs(input)).toBe("");
  });
  it("keeps local paints and removes references outside the drawing", () => {
    const drawing = cleanDrawing(`<svg>
      <defs><linearGradient id="sky"><stop offset="0%" stop-color="#fff"/></linearGradient></defs>
      <rect fill="url(#sky)" stroke="url(https://palette.invalid/colors.svg#stroke)"/>
      <circle clip-path="url(https://palette.invalid/shapes.svg#edge)"/>
    </svg>`);
    expect(drawing.attribute("rect", "fill")).toBe("url(#sky)");
    expect(drawing.attribute("stop", "stop-color")).toBe("#fff");
    expect(drawing.attribute("rect", "stroke")).toBeUndefined();
    expect(drawing.attribute("circle", "clip-path")).toBeUndefined();
  });

  it("keeps local gradient inheritance and presentation visibility", () => {
    const drawing = cleanDrawing(`<svg xmlns:xlink="${XLINK}">
      <defs>
        <linearGradient id="base"><stop offset="0%" stop-color="red"/></linearGradient>
        <radialGradient id="sky" xlink:href="#base"/>
      </defs>
      <g display="none"><text>Layout label</text></g>
      <circle visibility="hidden" fill="url(#sky)"/>
    </svg>`);
    expect(drawing.attribute("radialGradient", "href")).toBe("#base");
    expect(drawing.attribute("g", "display")).toBe("none");
    expect(drawing.attribute("circle", "visibility")).toBe("hidden");
  });

  it("enforces the drawing limits without returning partial XML", () => {
    const groups = (count: number) => `<svg>${"<g>".repeat(count)}${"</g>".repeat(count)}</svg>`;
    expect(cleanDrawing(groups(127)).names).toHaveLength(128);
    expect(sanitizeDocumentSvgExternalRefs(groups(128))).toBe("");
    expect(sanitizeDocumentSvgExternalRefs(`<svg>${"<g/>".repeat(50_000)}</svg>`)).toBe("");
    expect(sanitizeDocumentSvgExternalRefs(`<svg>${" ".repeat(4_194_304)}</svg>`)).toBe("");
    expect(sanitizeDocumentSvgExternalRefs("<drawing/>")).toBe("");
  });
});
