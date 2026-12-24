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

function parseRefNumbers(text: string): number[] {
  const refs = text.match(/\b(\d+)\s+0\s+R\b/g) ?? [];
  return refs
    .map((ref) => Number.parseInt(ref.split(/\s+/)[0] ?? "0", 10))
    .filter((n) => Number.isFinite(n) && n > 0);
}

function findDictRange(text: string, marker: string): { start: number; end: number } | null {
  const markerIdx = text.indexOf(marker);
  if (markerIdx === -1) return null;
  const openIdx = text.indexOf("<<", markerIdx);
  if (openIdx === -1) return null;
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
  return new TextDecoder("latin1").decode(bytes);
}

function decodePdfLiteralString(raw: string): string {
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    bytes[i] = raw.charCodeAt(i) & 0xff;
  }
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
  const text = new TextDecoder("latin1").decode(bytes);
  const ocRange = findDictRange(text, "/OCProperties");
  if (!ocRange) return [];

  const ocDict = text.slice(ocRange.start, ocRange.end);
  const ocgsMatch = /\/OCGs\s*\[([^\]]*)\]/s.exec(ocDict);
  const ocgNums = ocgsMatch?.[1] ? parseRefNumbers(ocgsMatch[1]) : [];
  if (ocgNums.length === 0) return [];

  const offMatch = /\/OFF\s*\[([^\]]*)\]/s.exec(ocDict);
  const offSet = new Set(offMatch?.[1] ? parseRefNumbers(offMatch[1]) : []);

  const layers: PdfLayer[] = [];
  for (const objNum of ocgNums) {
    const objRegex = new RegExp(`(?:^|\\r|\\n)${objNum}\\s+0\\s+obj\\b([\\s\\S]{0,600}?)endobj`);
    const objMatch = objRegex.exec(text);
    const body = objMatch?.[1] ?? "";
    if (!body.includes("/OCG")) continue;

    layers.push({
      id: `ocg-${objNum}`,
      name: extractOcgName(body, objNum),
      visible: !offSet.has(objNum),
      objNum,
    });
  }

  return layers;
}

export function applyPdfLayerVisibility(bytes: Uint8Array, hiddenObjNums: number[]): Uint8Array {
  const text = new TextDecoder("latin1").decode(bytes);
  const ocRange = findDictRange(text, "/OCProperties");
  if (!ocRange) return new Uint8Array(bytes);

  const ocDict = text.slice(ocRange.start, ocRange.end);
  const newOffStr = `/OFF [${hiddenObjNums.map((n) => `${n} 0 R`).join(" ")}]`;

  let nextDict = ocDict;
  if (/\/OFF\s*\[[^\]]*\]/s.test(ocDict)) {
    nextDict = ocDict.replace(/\/OFF\s*\[[^\]]*\]/s, newOffStr);
  } else if (/\/D\s*<</.test(ocDict)) {
    nextDict = ocDict.replace(/\/D\s*<</, `/D << ${newOffStr} `);
  } else {
    nextDict = ocDict.replace(/>>$/, ` /D << ${newOffStr} >> >>`);
  }

  const encoded = new TextEncoder().encode(nextDict);
  const out = new Uint8Array(bytes.byteLength - (ocRange.end - ocRange.start) + encoded.byteLength);
  out.set(bytes.subarray(0, ocRange.start), 0);
  out.set(encoded, ocRange.start);
  out.set(bytes.subarray(ocRange.end), ocRange.start + encoded.byteLength);
  return out;
}
