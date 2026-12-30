import { SaxesParser, type SaxesTagNS } from "saxes";
import type { LoadedFontAsset } from "./font-loader.js";
import { normalizeFontFamilyName } from "./font-manifest.js";

const GENERIC_FONT_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
  "inherit",
  "initial",
  "unset",
]);

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function addFamilyCandidates(rawValue: string, target: Set<string>): void {
  for (const part of rawValue.split(",")) {
    const cleaned = normalizeFontFamilyName(part);
    if (cleaned && !GENERIC_FONT_FAMILIES.has(cleaned.toLowerCase())) {
      target.add(cleaned);
    }
  }
}

export function extractSvgFontFamilies(svg: string): Set<string> {
  const families = new Set<string>();
  const attrRegex = /\bfont-family\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let match = attrRegex.exec(svg);
  while (match !== null) {
    addFamilyCandidates(match[1] ?? match[2] ?? "", families);
    match = attrRegex.exec(svg);
  }
  const styleRegex = /\bfont-family\s*:\s*([^;"'}]+)/gi;
  match = styleRegex.exec(svg);
  while (match !== null) {
    addFamilyCandidates(match[1] ?? "", families);
    match = styleRegex.exec(svg);
  }
  return families;
}

const fontFaceCssCache = new WeakMap<Uint8Array, Map<string, string>>();
let fontFaceCssCacheHits = 0;

/** Returns the count of cached `@font-face` CSS hits (for perf/regression testing). */
export function getSvgFontCssCacheHits(): number {
  return fontFaceCssCacheHits;
}

export function buildSvgFontFaceCss(assets: LoadedFontAsset[]): string {
  const rules: string[] = [];
  for (const asset of assets) {
    const weight = asset.entry.weight ?? "400";
    const style = asset.entry.style ?? "normal";
    const key = `${asset.entry.family}|${weight}|${style}|${asset.mimeType}|${asset.format}`;
    let byKey = fontFaceCssCache.get(asset.bytes);
    const cached = byKey?.get(key);
    if (cached !== undefined) {
      fontFaceCssCacheHits += 1;
      rules.push(cached);
      continue;
    }
    const b64 = encodeBase64(asset.bytes);
    const rule = `@font-face{font-family:"${asset.entry.family}";src:url("data:${asset.mimeType};base64,${b64}") format("${asset.format}");font-weight:${weight};font-style:${style};}`;
    if (!byKey) {
      byKey = new Map();
      fontFaceCssCache.set(asset.bytes, byKey);
    }
    byKey.set(key, rule);
    rules.push(rule);
  }
  return rules.join("");
}

function buildFontFamilyReplacement(
  rawList: string,
  lookup: Map<string, string>,
  disableBrowserFallback: boolean,
): string | null {
  let replaced: string | null = null;
  for (const part of rawList.split(",")) {
    const cleaned = normalizeFontFamilyName(part);
    const mapped = lookup.get(cleaned.toLowerCase());
    if (mapped) {
      replaced = mapped;
      break;
    }
  }
  if (!replaced) return null;
  if (replaced === "sans-serif") return replaced;
  return disableBrowserFallback ? `'${replaced}'` : `'${replaced}', sans-serif`;
}

function insertSvgFontStyle(svg: string, css: string): string {
  const parser = new SaxesParser({ xmlns: true });
  const rootRead = Symbol();
  let root: { tag: SaxesTagNS; openEnd: number } | undefined;
  parser.on("opentag", (tag) => {
    root = { tag, openEnd: parser.position };
    // Only the root start tag is needed, even for large HWP page SVGs.
    throw rootRead;
  });
  try {
    parser.write(svg).close();
  } catch (error) {
    if (error !== rootRead) return svg;
  }
  if (root?.tag.local !== "svg") return svg;
  const { tag, openEnd } = root;
  if (tag.uri && tag.uri !== "http://www.w3.org/2000/svg") return svg;
  const style = tag.prefix ? `${tag.prefix}:style` : "style";
  const styleTag = `<${style} type="text/css"><![CDATA[${css}]]></${style}>`;
  const before = tag.isSelfClosing ? `${svg.slice(0, openEnd - 2)}>` : svg.slice(0, openEnd);
  const after = tag.isSelfClosing ? `</${tag.name}>${svg.slice(openEnd)}` : svg.slice(openEnd);
  return `${before}${styleTag}${after}`;
}

export function rewriteSvgWithWebFonts(
  svg: string,
  familyMap: Map<string, string>,
  loadedAssets: LoadedFontAsset[],
  disableBrowserFallback: boolean,
): string {
  if (!loadedAssets.length && !familyMap.size) return svg;
  const lookup = new Map<string, string>();
  for (const [source, target] of familyMap.entries()) {
    lookup.set(normalizeFontFamilyName(source).toLowerCase(), target);
  }

  let result = svg.replace(
    /\bfont-family\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
    (full, dq?: string, sq?: string) => {
      const replacement = buildFontFamilyReplacement(
        dq ?? sq ?? "",
        lookup,
        disableBrowserFallback,
      );
      return replacement ? `font-family="${replacement}"` : full;
    },
  );

  result = result.replace(/\bfont-family\s*:\s*([^;"'}]+)/gi, (full, val: string) => {
    const replacement = buildFontFamilyReplacement(val, lookup, disableBrowserFallback);
    return replacement ? `font-family:${replacement}` : full;
  });

  const css = buildSvgFontFaceCss(loadedAssets);
  if (!css) return result;
  return insertSvgFontStyle(result, css);
}
