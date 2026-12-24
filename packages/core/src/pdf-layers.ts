export interface PdfLayer {
  id: string;
  name: string;
  visible: boolean;
  objNum: number;
}

export interface PdfLayerState {
  layers: PdfLayer[];
}

export class PdfLayerController {
  private layers: PdfLayer[] = [];

  setLayers(layers: PdfLayer[]): void {
    this.layers = layers.map((l) => ({ ...l }));
  }

  getLayers(): PdfLayer[] {
    return this.layers.map((l) => ({ ...l }));
  }

  toggleLayer(id: string): boolean {
    const layer = this.layers.find((l) => l.id === id);
    if (!layer) return false;
    layer.visible = !layer.visible;
    return true;
  }

  setLayerVisible(id: string, visible: boolean): boolean {
    const layer = this.layers.find((l) => l.id === id);
    if (!layer) return false;
    layer.visible = visible;
    return true;
  }

  showAll(): void {
    for (const layer of this.layers) {
      layer.visible = true;
    }
  }

  hideAll(): void {
    for (const layer of this.layers) {
      layer.visible = false;
    }
  }

  getHiddenObjectNumbers(): number[] {
    return this.layers.filter((l) => !l.visible).map((l) => l.objNum);
  }
}

function bytesToLatin1String(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  }
  return parts.join("");
}

function latin1StringToBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    out[i] = str.charCodeAt(i) & 0xff;
  }
  return out;
}

function parseRefNumbers(text: string): number[] {
  const refs = text.match(/\b(\d+)\s+0\s+R\b/g) ?? [];
  return refs
    .map((ref) => Number.parseInt(ref.split(/\s+/)[0] ?? "0", 10))
    .filter((n) => Number.isFinite(n) && n > 0);
}

function findBalancedDictRange(
  text: string,
  openIdx: number,
): { start: number; end: number } | null {
  if (text[openIdx] !== "<" || text[openIdx + 1] !== "<") return null;
  let depth = 0;
  for (let i = openIdx; i < text.length - 1; i++) {
    if (text[i] === "<" && text[i + 1] === "<") {
      depth += 1;
      i += 1;
    } else if (text[i] === ">" && text[i + 1] === ">") {
      depth -= 1;
      i += 1;
      if (depth === 0) {
        return { start: openIdx, end: i + 1 };
      }
    }
  }
  return null;
}

function findOcPropertiesRange(text: string): { start: number; end: number } | null {
  const markerIdx = text.indexOf("/OCProperties");
  if (markerIdx === -1) return null;
  const after = text.slice(markerIdx + "/OCProperties".length);
  const wsLen = (/^\s*/.exec(after)?.[0] ?? "").length;
  const valueStart = markerIdx + "/OCProperties".length + wsLen;

  if (text.startsWith("<<", valueStart)) {
    return findBalancedDictRange(text, valueStart);
  }

  const refMatch = /^(\d+)\s+0\s+R\b/.exec(text.slice(valueStart));
  if (!refMatch?.[1]) return null;
  const objNum = Number.parseInt(refMatch[1], 10);
  const objRegex = new RegExp(`(?:^|\\r|\\n)${objNum}\\s+0\\s+obj\\b`);
  const objMatch = objRegex.exec(text);
  if (!objMatch) return null;

  const objBodyStart = objMatch.index + objMatch[0].length;
  const endObjIdx = text.indexOf("endobj", objBodyStart);
  const openIdx = text.indexOf("<<", objBodyStart);
  if (openIdx === -1 || (endObjIdx !== -1 && openIdx > endObjIdx)) return null;
  return findBalancedDictRange(text, openIdx);
}

function decodeHexPdfString(hexRaw: string): string {
  const hex = hexRaw.replace(/\s+/g, "");
  const padded = hex.length % 2 === 1 ? `${hex}0` : hex;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  return bytesToLatin1String(bytes);
}

function decodePdfLiteralString(raw: string): string {
  const bytes = latin1StringToBytes(raw);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  return raw;
}

function extractOcgName(objBody: string, objNum: number): string {
  const literal = /\/Name\s*\(([^)]*)\)/.exec(objBody);
  if (literal?.[1] !== undefined) {
    return decodePdfLiteralString(literal[1]);
  }
  const hex = /\/Name\s*<([0-9A-Fa-f\s]+)>/.exec(objBody);
  if (hex?.[1] !== undefined) {
    return decodeHexPdfString(hex[1]);
  }
  return `Layer ${objNum}`;
}

export function extractPdfLayers(bytes: Uint8Array): PdfLayer[] {
  const text = bytesToLatin1String(bytes);
  const ocRange = findOcPropertiesRange(text);
  if (!ocRange) return [];

  const ocDict = text.slice(ocRange.start, ocRange.end);
  const ocgsMatch = /\/OCGs\s*\[([^\]]*)\]/s.exec(ocDict);
  const ocgNums = ocgsMatch?.[1] ? parseRefNumbers(ocgsMatch[1]) : [];
  if (ocgNums.length === 0) return [];

  const dIdx = ocDict.indexOf("/D");
  const dOpen = dIdx === -1 ? -1 : ocDict.indexOf("<<", dIdx);
  const dRange = dOpen === -1 ? null : findBalancedDictRange(ocDict, dOpen);
  const dDict = dRange ? ocDict.slice(dRange.start, dRange.end) : ocDict;

  const baseState = /\/BaseState\s*\/(ON|OFF|Unchanged)\b/.exec(dDict)?.[1] ?? "ON";
  const offMatch = /\/OFF\s*\[([^\]]*)\]/s.exec(dDict);
  const offSet = new Set(offMatch?.[1] ? parseRefNumbers(offMatch[1]) : []);
  const onMatch = /\/ON\s*\[([^\]]*)\]/s.exec(dDict);
  const onSet = new Set(onMatch?.[1] ? parseRefNumbers(onMatch[1]) : []);

  const layers: PdfLayer[] = [];
  for (const objNum of ocgNums) {
    const objRegex = new RegExp(`(?:^|\\r|\\n)${objNum}\\s+0\\s+obj\\b([\\s\\S]{0,600}?)endobj`);
    const objMatch = objRegex.exec(text);
    const body = objMatch?.[1] ?? "";
    if (!body.includes("/OCG")) continue;

    const visible =
      baseState === "OFF" ? onSet.has(objNum) && !offSet.has(objNum) : !offSet.has(objNum);
    layers.push({
      id: `ocg-${objNum}`,
      name: extractOcgName(body, objNum),
      visible,
      objNum,
    });
  }

  return layers;
}

export function applyPdfLayerVisibility(bytes: Uint8Array, hiddenObjNums: number[]): Uint8Array {
  const text = bytesToLatin1String(bytes);
  const ocRange = findOcPropertiesRange(text);
  if (!ocRange) return new Uint8Array(bytes);

  const ocDict = text.slice(ocRange.start, ocRange.end);
  const newOffStr = `/OFF [${hiddenObjNums.map((n) => `${n} 0 R`).join(" ")}]`;

  let nextDict = ocDict;
  if (/\/OFF\s*\[[^\]]*\]/s.test(nextDict)) {
    nextDict = nextDict.replace(/\/OFF\s*\[[^\]]*\]/s, newOffStr);
  } else if (/\/D\s*<</.test(nextDict)) {
    nextDict = nextDict.replace(/\/D\s*<</, `/D << ${newOffStr} `);
  } else {
    nextDict = nextDict.replace(/>>$/, ` /D << ${newOffStr} >> >>`);
  }
  nextDict = nextDict.replace(/\/BaseState\s*\/OFF\b/, "/BaseState /ON");

  const encoded = latin1StringToBytes(nextDict);
  const out = new Uint8Array(bytes.byteLength - (ocRange.end - ocRange.start) + encoded.byteLength);
  out.set(bytes.subarray(0, ocRange.start), 0);
  out.set(encoded, ocRange.start);
  out.set(bytes.subarray(ocRange.end), ocRange.start + encoded.byteLength);
  return out;
}
