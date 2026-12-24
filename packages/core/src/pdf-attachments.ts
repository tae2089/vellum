export interface PdfAttachment {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  description: string;
  data: Uint8Array;
  compressed: boolean;
}

function decodeHexString(hexRaw: string): string {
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

function readPdfStringField(dict: string, key: string): string {
  const lit = new RegExp(`/${key}\\s*\\(([^)]*)\\)`).exec(dict);
  if (lit?.[1] !== undefined) return lit[1];
  const hex = new RegExp(`/${key}\\s*<([0-9A-Fa-f\\s]+)>`).exec(dict);
  if (hex?.[1] !== undefined) return decodeHexString(hex[1]);
  return "";
}

function decodePdfName(raw: string): string {
  return raw.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) =>
    String.fromCharCode(Number.parseInt(h, 16)),
  );
}

function findObjectSlice(
  bytes: Uint8Array,
  text: string,
  objNum: number,
): { start: number; end: number; header: string } | null {
  const regex = new RegExp(`(?:^|\\r|\\n)${objNum}\\s+0\\s+obj\\b`);
  const match = regex.exec(text);
  if (!match) return null;
  const objStart = match.index + match[0].length;
  const endObjIdx = text.indexOf("endobj", objStart);
  if (endObjIdx === -1) return null;

  const streamIdx = text.indexOf("stream", objStart);
  if (streamIdx === -1 || streamIdx > endObjIdx) {
    return { start: objStart, end: objStart, header: text.slice(objStart, endObjIdx) };
  }

  let dataStart = streamIdx + 6;
  if (bytes[dataStart] === 0x0d && bytes[dataStart + 1] === 0x0a) dataStart += 2;
  else if (bytes[dataStart] === 0x0a || bytes[dataStart] === 0x0d) dataStart += 1;

  const endStreamIdx = text.indexOf("endstream", dataStart);
  if (endStreamIdx === -1 || endStreamIdx > endObjIdx) return null;

  let dataEnd = endStreamIdx;
  if (dataEnd > dataStart && bytes[dataEnd - 1] === 0x0a) dataEnd -= 1;
  if (dataEnd > dataStart && bytes[dataEnd - 1] === 0x0d) dataEnd -= 1;

  return { start: dataStart, end: dataEnd, header: text.slice(objStart, streamIdx) };
}

async function tryInflateFlate(raw: Uint8Array): Promise<{ data: Uint8Array; inflated: boolean }> {
  if (typeof DecompressionStream === "undefined") {
    return { data: raw, inflated: false };
  }
  try {
    const stream = new Blob([raw.slice()]).stream().pipeThrough(new DecompressionStream("deflate"));
    const buf = await new Response(stream).arrayBuffer();
    return { data: new Uint8Array(buf), inflated: true };
  } catch {
    return { data: raw, inflated: false };
  }
}

export async function extractPdfAttachments(bytes: Uint8Array): Promise<PdfAttachment[]> {
  const text = new TextDecoder("latin1").decode(bytes);
  const filespecRegex = /(\d+)\s+0\s+obj\b([\s\S]*?)endobj/g;
  const attachments: PdfAttachment[] = [];

  for (const match of text.matchAll(filespecRegex)) {
    const body = match[2] ?? "";
    if (!body.includes("/Filespec") && !body.includes("/EF")) continue;
    const efMatch = /\/EF\s*<<[\s\S]*?\/(?:UF|F)\s+(\d+)\s+0\s+R/.exec(body);
    if (!efMatch?.[1]) continue;

    const streamObjNum = Number.parseInt(efMatch[1], 10);
    const streamSlice = findObjectSlice(bytes, text, streamObjNum);
    if (!streamSlice) continue;

    const fileName =
      readPdfStringField(body, "UF") ||
      readPdfStringField(body, "F") ||
      `attachment-${streamObjNum}.bin`;
    const description = readPdfStringField(body, "Desc");
    const subtypeMatch = /\/Subtype\s*\/([^\s/<>[\]()]+)/.exec(streamSlice.header);
    const mimeType = subtypeMatch?.[1]
      ? decodePdfName(subtypeMatch[1])
      : "application/octet-stream";

    const rawBytes = bytes.slice(streamSlice.start, streamSlice.end);
    const isFlate = /\/Filter\s*\/FlateDecode/.test(streamSlice.header);
    let data: Uint8Array = rawBytes;
    let compressed = false;

    if (isFlate) {
      const result = await tryInflateFlate(rawBytes);
      data = result.data;
      compressed = !result.inflated;
    }

    attachments.push({
      id: `att-${streamObjNum}`,
      fileName,
      mimeType,
      size: data.byteLength,
      description,
      data,
      compressed,
    });
  }

  return attachments;
}

export function formatAttachmentSize(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`;
}
