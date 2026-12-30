import { SaxesParser, type SaxesTagNS } from "saxes";
import { parseCssFontFamilies } from "./css-font-family-list.js";
import { quoteCssString } from "./css-token-syntax.js";
import type { LoadedFontAsset } from "./font-loader.js";
import { normalizeFontFamilyName } from "./font-manifest.js";
import { SVG_NAMESPACE, scanSvgFontDeclarations } from "./svg-font-declarations.js";

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function extractSvgFontFamilies(svg: string): Set<string> {
  const families = new Set<string>();
  for (const { value } of scanSvgFontDeclarations(svg)) {
    for (const family of parseCssFontFamilies(value)) families.add(family);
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
    const family = quoteCssString(asset.entry.family, '"');
    const rule = `@font-face{font-family:${family};src:url("data:${asset.mimeType};base64,${b64}") format("${asset.format}");font-weight:${weight};font-style:${style};}`;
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
  for (const family of parseCssFontFamilies(rawList)) {
    const mapped =
      lookup.get(family.toLowerCase()) ?? lookup.get(normalizeFontFamilyName(family).toLowerCase());
    if (!mapped) continue;
    if (mapped === "sans-serif") return mapped;
    const css = quoteCssString(mapped, "'");
    return disableBrowserFallback ? css : `${css}, sans-serif`;
  }
  return null;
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
  if (tag.uri && tag.uri !== SVG_NAMESPACE) return svg;
  const style = tag.prefix ? `${tag.prefix}:style` : "style";
  const styleTag = `<${style} type="text/css"><![CDATA[${css.replaceAll("]]>", "]]]]><![CDATA[>")}]]></${style}>`;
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
    const normalized = normalizeFontFamilyName(source).toLowerCase();
    if (!lookup.has(normalized)) lookup.set(normalized, target);
    lookup.set(source.toLowerCase(), target);
  }

  const parts: string[] = [];
  let position = 0;
  if (lookup.size) {
    for (const declaration of scanSvgFontDeclarations(svg)) {
      const replacement = buildFontFamilyReplacement(
        declaration.value,
        lookup,
        disableBrowserFallback,
      );
      if (!replacement) continue;
      parts.push(svg.slice(position, declaration.start), declaration.escape(replacement));
      position = declaration.end;
    }
  }
  parts.push(svg.slice(position));
  const result = parts.join("");

  const css = buildSvgFontFaceCss(loadedAssets);
  if (!css) return result;
  return insertSvgFontStyle(result, css);
}
