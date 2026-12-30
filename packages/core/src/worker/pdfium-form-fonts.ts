export type PdfFontScript = "latin" | "korean" | "japanese" | "zh-cn" | "zh-tw";

export interface ScriptFontSpec {
  script: Exclude<PdfFontScript, "latin">;
  resourceName: "/KFont" | "/JFont" | "/CFont" | "/TFont";
  baseFont: string;
  encoding: string;
  ordering: string;
  supplement: number;
}

export const CJK_FONT_SPECS: Record<Exclude<PdfFontScript, "latin">, ScriptFontSpec> = {
  korean: {
    script: "korean",
    resourceName: "/KFont",
    baseFont: "/HYGoThic-Medium",
    encoding: "/UniKS-UTF16-H",
    ordering: "Korea1",
    supplement: 2,
  },
  japanese: {
    script: "japanese",
    resourceName: "/JFont",
    baseFont: "/HeiseiKakuGo-W5",
    encoding: "/UniJIS-UTF16-H",
    ordering: "Japan1",
    supplement: 6,
  },
  "zh-cn": {
    script: "zh-cn",
    resourceName: "/CFont",
    baseFont: "/STSong-Light",
    encoding: "/UniGB-UTF16-H",
    ordering: "GB1",
    supplement: 4,
  },
  "zh-tw": {
    script: "zh-tw",
    resourceName: "/TFont",
    baseFont: "/MSung-Light",
    encoding: "/UniCNS-UTF16-H",
    ordering: "CNS1",
    supplement: 4,
  },
};

export const ASCII_PRINTABLE = /^[\x20-\x7e]+$/;
export const BOPOMOFO_OR_TRAD_COMPAT = /[\u3100-\u312f\u31a0-\u31bf\uf900-\ufaff]/;
export const TRADITIONAL_HINT_CHARS = /[繁體國學為與這個對會說過來時間們進開關門長東車馬魚鳥龍龜]/;

export function detectCharScript(ch: string, hasTraditionalContext = false): PdfFontScript {
  if (ASCII_PRINTABLE.test(ch)) return "latin";
  const cp = ch.codePointAt(0) ?? 0;
  if (
    (cp >= 0x1100 && cp <= 0x11ff) ||
    (cp >= 0x3130 && cp <= 0x318f) ||
    (cp >= 0xac00 && cp <= 0xd7af)
  ) {
    return "korean";
  }
  if ((cp >= 0x3040 && cp <= 0x30ff) || (cp >= 0x31f0 && cp <= 0x31ff)) {
    return "japanese";
  }
  if (BOPOMOFO_OR_TRAD_COMPAT.test(ch)) return "zh-tw";
  if ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf)) {
    return hasTraditionalContext ? "zh-tw" : "zh-cn";
  }
  return "korean";
}

function resolveDictRef(
  body: string,
  key: string,
  objMap: ReadonlyMap<number, string>,
): string | null {
  const ref = new RegExp(`\\/${key}\\s+(\\d+)\\s+\\d+\\s+R\\b`).exec(body);
  if (ref?.[1]) return objMap.get(Number.parseInt(ref[1], 10)) ?? null;
  const inline = new RegExp(`\\/${key}\\s*<<([\\s\\S]*?)>>`).exec(body);
  return inline ? `<<${inline[1]}>>` : null;
}

/** Reads indirect font object numbers declared under `/Catalog -> /AcroForm -> /DR -> /Font`. */
export function readAcroFormDrFonts(
  rootObjNum: number,
  objMap: ReadonlyMap<number, string>,
): Map<string, number> {
  const result = new Map<string, number>();
  const rootBody = objMap.get(rootObjNum);
  const acroBody = rootBody ? resolveDictRef(rootBody, "AcroForm", objMap) : null;
  const drBody = acroBody ? resolveDictRef(acroBody, "DR", objMap) : null;
  const fontDict = drBody ? resolveDictRef(drBody, "Font", objMap) : null;
  if (!fontDict) return result;
  for (const m of fontDict.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R\b/g)) {
    const name = m[1];
    const objNum = Number.parseInt(m[2] ?? "0", 10);
    if (name && objNum > 0) result.set(`/${name}`, objNum);
  }
  return result;
}
