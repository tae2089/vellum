import { SaxesParser, type SaxesTagNS } from "saxes";

const maxUnits = 4 * 1024 * 1024;
const svgNamespace = "http://www.w3.org/2000/svg";
const xlinkNamespace = "http://www.w3.org/1999/xlink";
const elements = new Set([
  "svg",
  "g",
  "defs",
  "symbol",
  "use",
  "image",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "title",
  "desc",
  "text",
  "tspan",
  "clipPath",
  "linearGradient",
  "radialGradient",
  "stop",
]);
const localReferences = new Set(["use", "linearGradient", "radialGradient"]);
const textContainers = new Set(["title", "desc", "text", "tspan"]);
const lengths = new Set([
  "x",
  "y",
  "x1",
  "x2",
  "y1",
  "y2",
  "dx",
  "dy",
  "width",
  "height",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "fx",
  "fy",
  "fr",
  "offset",
  "stroke-width",
  "stroke-dashoffset",
  "font-size",
  "opacity",
  "fill-opacity",
  "stroke-opacity",
  "stop-opacity",
]);

const fragment = /^#[a-zA-Z_][\w.:-]*$/;
const paintServer = /^url\(#[a-zA-Z_][\w.:-]*\)$/;
const numberList = /^[0-9eE.,+\s-]+$/;
const length =
  /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?(?:%|px|pt|em|mm|cm|in)?$/;
const transform = /^(?:(?:translate|scale|rotate|matrix|skewX|skewY)\([0-9eE.,+\s-]+\)[,\s]*)+$/;
const color = /^(?:[a-zA-Z]+|#[a-fA-F0-9]{3,8}|(?:rgba?|hsla?)\([0-9.,%+\s/-]+\))$/;

// Only accept presentation values with a known grammar. In particular, CSS
// declarations, selectors and inherited document base URLs are not copied.
function allowedAttribute(name: string, value: string): boolean {
  if (lengths.has(name)) return length.test(value);
  switch (name) {
    case "display":
      return /^(?:none|inline|block)$/.test(value);
    case "visibility":
      return /^(?:hidden|collapse|visible)$/.test(value);
    case "id":
      return fragment.test(`#${value}`);
    case "viewBox":
    case "points":
    case "stroke-dasharray":
      return numberList.test(value);
    case "d":
      return /^[MmZzLlHhVvCcSsQqTtAa0-9eE.+,\s-]+$/.test(value);
    case "transform":
    case "gradientTransform":
      return transform.test(value);
    case "gradientUnits":
    case "clipPathUnits":
      return /^(?:userSpaceOnUse|objectBoundingBox)$/.test(value);
    case "clip-path":
      return paintServer.test(value);
    case "fill":
    case "stroke":
      return paintServer.test(value) || color.test(value);
    case "color":
    case "stop-color":
      return color.test(value);
    case "text-anchor":
      return /^(?:start|middle|end)$/.test(value);
    case "font-family":
      return /^(?:serif|sans-serif|monospace|system-ui)$/.test(value);
    case "font-weight":
      return /^(?:normal|bold|[1-9]00)$/.test(value);
    case "stroke-linecap":
      return /^(?:butt|round|square)$/.test(value);
    case "stroke-linejoin":
      return /^(?:miter|round|bevel)$/.test(value);
    case "fill-rule":
    case "clip-rule":
      return /^(?:evenodd|nonzero)$/.test(value);
    default:
      return false;
  }
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("\r", "&#13;");
}

function serializeAttributes(tag: SaxesTagNS, allowImage: (value: string) => boolean): string {
  let output = "";
  let href: string | undefined;
  for (const attr of Object.values(tag.attributes)) {
    const value = attr.value.trim();
    if (attr.local === "href") {
      if (!attr.uri) href = value;
      else if (attr.uri === xlinkNamespace) href ??= value;
    } else if (!attr.uri && allowedAttribute(attr.local, value)) {
      output += ` ${attr.local}="${escapeXml(value)}"`;
    }
  }
  if (
    href &&
    ((localReferences.has(tag.local) && fragment.test(href)) ||
      (tag.local === "image" && allowImage(href)))
  ) {
    output += ` href="${escapeXml(href)}"`;
  }
  return output;
}

/** Serialize a standalone static SVG. Ignore unrecognized subtrees as a unit. */
export function staticSvg(svg: string, allowImage: (value: string) => boolean): string {
  if (!svg || svg.length > maxUnits) return "";
  const parser = new SaxesParser({ xmlns: true });
  const stack: (string | undefined)[] = [];
  const output: string[] = [];
  let count = 0;
  const abort = () => {
    throw new Error("Unsupported SVG");
  };
  const text = (value: string) => {
    if (textContainers.has(stack.at(-1) ?? "")) output.push(escapeXml(value));
  };
  parser.on("doctype", abort);
  parser.on("text", text);
  parser.on("cdata", text);
  parser.on("opentag", (tag) => {
    if (++count > 50000 || stack.length >= 128) abort();
    const root = stack.length === 0;
    if (
      (root ? tag.local !== "svg" : !stack.at(-1)) ||
      (tag.uri && tag.uri !== svgNamespace) ||
      !elements.has(tag.local)
    ) {
      stack.push(undefined);
      return;
    }
    const ns = root ? ` xmlns="${svgNamespace}"` : "";
    output.push(`<${tag.local}${ns}${serializeAttributes(tag, allowImage)}>`);
    stack.push(tag.local);
  });
  parser.on("closetag", () => {
    const name = stack.pop();
    if (name) output.push(`</${name}>`);
  });

  try {
    parser.write(svg).close();
    const result = output.join("");
    return result.length <= maxUnits ? result : "";
  } catch {
    // Never return a partial document after an XML error or a budget stop.
    return "";
  }
}
