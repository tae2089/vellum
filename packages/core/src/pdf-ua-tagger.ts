import { stripBalancedPdfDictEntry } from "./pdf-dict-strip.js";
import { parseIndirectObjects, splitObjectStream } from "./pdf-object-parser.js";
import { assertUnencryptedPdf } from "./pdf-page-tree.js";
import { decodeLatin1Fast, decodeTrailerTail, encodeRawLatin1 } from "./pdf-raw-latin1.js";

export type PdfTransparencyKind =
  "smask" | "alpha-stroke" | "alpha-fill" | "blend-mode" | "transparency-group";

export interface PdfTransparencyFinding {
  objectNumber: number;
  kind: PdfTransparencyKind;
  detail: string;
}

export interface PdfUaTagOptions {
  lang?: string;
  title?: string;
  paragraphs?: string[];
  figures?: { alt: string }[];
}

export interface EmbedUnembeddedFontsResult {
  bytes: Uint8Array;
  embeddedCount: number;
}

const ASCII_ENC = new TextEncoder();

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escapePdfStr(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

function inspectDictTransparency(objNum: number, dict: string): PdfTransparencyFinding[] {
  const findings: PdfTransparencyFinding[] = [];
  const smask = /\/SMask\s+(?!\/None\b)(\S+(?:\s+\d+\s+R)?)/.exec(dict);
  if (smask?.[1]) {
    findings.push({ objectNumber: objNum, kind: "smask", detail: `/SMask ${smask[1]}` });
  }
  const caStroke = /\/CA\s+([0-9.]+)/.exec(dict);
  if (caStroke?.[1] && Number.parseFloat(caStroke[1]) < 1) {
    findings.push({ objectNumber: objNum, kind: "alpha-stroke", detail: `/CA ${caStroke[1]}` });
  }
  const caFill = /\/ca\s+([0-9.]+)/.exec(dict);
  if (caFill?.[1] && Number.parseFloat(caFill[1]) < 1) {
    findings.push({ objectNumber: objNum, kind: "alpha-fill", detail: `/ca ${caFill[1]}` });
  }
  const bm = /\/BM\s*\/([A-Za-z]+)/.exec(dict);
  if (bm?.[1] && bm[1] !== "Normal" && bm[1] !== "Compatible") {
    findings.push({ objectNumber: objNum, kind: "blend-mode", detail: `/BM /${bm[1]}` });
  }
  if (/\/S\s*\/Transparency\b/.test(dict)) {
    findings.push({ objectNumber: objNum, kind: "transparency-group", detail: "/S /Transparency" });
  }
  return findings;
}

/** Audits indirect object dictionaries for PDF transparency features affecting PDF/A flattening (#739). */
export function auditPdfTransparency(pdfBytes: Uint8Array): PdfTransparencyFinding[] {
  const findings: PdfTransparencyFinding[] = [];
  for (const obj of parseIndirectObjects(pdfBytes)) {
    const sp = splitObjectStream(obj.bodyBytes);
    const dict = decodeLatin1Fast(sp ? obj.bodyBytes.subarray(0, sp.dictEnd) : obj.bodyBytes);
    findings.push(...inspectDictTransparency(obj.objectNumber, dict));
  }
  return findings;
}

interface ClassicTrailer {
  size: number;
  rootRef: string;
  rootNum: number;
  prevXref: number;
}

function readClassicTrailer(pdfBytes: Uint8Array): ClassicTrailer {
  assertUnencryptedPdf(pdfBytes, "PDF/UA tag/embed font");
  const tail = decodeTrailerTail(pdfBytes);
  let prevXref = -1;
  const re = /startxref\s+(\d+)/g;
  let m = re.exec(tail);
  while (m) {
    prevXref = Number.parseInt(m[1] ?? "-1", 10);
    m = re.exec(tail);
  }
  const tIdx = tail.lastIndexOf("trailer");
  const slice = tIdx >= 0 ? tail.slice(tIdx) : tail;
  const size = Number.parseInt(/\/Size\s+(\d+)/.exec(slice)?.[1] ?? "0", 10);
  const rootRef = /\/Root\s+(\d+\s+\d+\s+R)/.exec(slice)?.[1] ?? "1 0 R";
  const rootNum = Number.parseInt(rootRef, 10);
  return { size, rootRef, rootNum, prevXref };
}

function appendIncrementalObjects(
  original: Uint8Array,
  newObjects: { id: number; bytes: Uint8Array }[],
  nextSize: number,
  trailer: ClassicTrailer,
): Uint8Array {
  if (newObjects.length === 0) return original;
  const chunks: Uint8Array[] = [original];
  let offset = original.byteLength;
  const push = (b: Uint8Array) => {
    chunks.push(b);
    offset += b.byteLength;
  };
  if (original[original.length - 1] !== 0x0a) push(ASCII_ENC.encode("\n"));

  const entries = newObjects.map((o) => {
    const off = offset;
    push(o.bytes);
    return { id: o.id, off };
  });
  entries.sort((a, b) => a.id - b.id);

  const xrefOffset = offset;
  let xref = "xref\n";
  let i = 0;
  while (i < entries.length) {
    const startId = entries[i]?.id ?? 0;
    let j = i + 1;
    while (j < entries.length && entries[j]?.id === (entries[j - 1]?.id ?? 0) + 1) j += 1;
    xref += `${startId} ${j - i}\n`;
    for (let k = i; k < j; k++) {
      xref += `${String(entries[k]?.off ?? 0).padStart(10, "0")} 00000 n \n`;
    }
    i = j;
  }
  const prevLine = trailer.prevXref >= 0 ? ` /Prev ${trailer.prevXref}` : "";
  xref += `trailer\n<< /Size ${nextSize} /Root ${trailer.rootRef}${prevLine} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  push(ASCII_ENC.encode(xref));

  const out = new Uint8Array(offset);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.byteLength;
  }
  return out;
}

function makeObjBytes(id: number, body: string): Uint8Array {
  return encodeRawLatin1(`${id} 0 obj\n${body}\nendobj\n`);
}

function makeStreamBytes(id: number, dict: string, data: Uint8Array): Uint8Array {
  const head = encodeRawLatin1(`${id} 0 obj\n${dict}\nstream\n`);
  const tail = encodeRawLatin1("\nendstream\nendobj\n");
  const buf = new Uint8Array(head.byteLength + data.byteLength + tail.byteLength);
  buf.set(head, 0);
  buf.set(data, head.byteLength);
  buf.set(tail, head.byteLength + data.byteLength);
  return buf;
}

function isFontUnembedded(dict: string, objMap: ReadonlyMap<number, string>): boolean {
  if (!/\/Type\s*\/Font\b/.test(dict) || /\/Subtype\s*\/Type3\b/.test(dict)) return false;
  if (/\/Subtype\s*\/Type0\b/.test(dict)) {
    const desc = /\/DescendantFonts\s*\[\s*(\d+)\s+\d+\s+R/.exec(dict)?.[1];
    if (desc && objMap.has(Number.parseInt(desc, 10))) return false;
  }
  const descRef = /\/FontDescriptor\s+(\d+)\s+\d+\s+R/.exec(dict)?.[1];
  if (descRef) {
    const descDict = objMap.get(Number.parseInt(descRef, 10)) ?? "";
    return !/\/FontFile[23]?\b/.test(descDict);
  }
  return !/\/FontFile[23]?\b/.test(dict);
}

/**
 * Attaches an embedded `/FontFile2` stream and `/FontDescriptor` to every unembedded
 * `/Type /Font` object using a non-destructive incremental PDF update (#739).
 */
export function embedUnembeddedFonts(
  pdfBytes: Uint8Array,
  fontBytes: Uint8Array,
): EmbedUnembeddedFontsResult {
  const trailer = readClassicTrailer(pdfBytes);
  const objects = parseIndirectObjects(pdfBytes);
  const objMap = new Map<number, string>();
  let maxId = trailer.size - 1;
  for (const o of objects) {
    maxId = Math.max(maxId, o.objectNumber);
    const sp = splitObjectStream(o.bodyBytes);
    objMap.set(
      o.objectNumber,
      decodeLatin1Fast(sp ? o.bodyBytes.subarray(0, sp.dictEnd) : o.bodyBytes),
    );
  }

  const targets = [...objMap.entries()].filter(([, d]) => isFontUnembedded(d, objMap));
  if (targets.length === 0) return { bytes: pdfBytes, embeddedCount: 0 };

  let nextId = maxId + 1;
  const fontFileId = nextId++;
  const newObjects: { id: number; bytes: Uint8Array }[] = [
    {
      id: fontFileId,
      bytes: makeStreamBytes(
        fontFileId,
        `<< /Length ${fontBytes.byteLength} /Length1 ${fontBytes.byteLength} >>`,
        fontBytes,
      ),
    },
  ];
  for (const [objNum, origDict] of targets) {
    const baseName = /\/BaseFont\s*\/([^\s/<>[\]()]+)/.exec(origDict)?.[1] ?? "VellumFallback";
    const descId = nextId++;
    newObjects.push({
      id: descId,
      bytes: makeObjBytes(
        descId,
        `<< /Type /FontDescriptor /FontName /${baseName} /Flags 32 /FontBBox [-100 -250 1000 900] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 ${fontFileId} 0 R >>`,
      ),
    });
    const stripped = stripBalancedPdfDictEntry(origDict.trim(), "/FontDescriptor").text;
    const patched = stripped.replace(/>>\s*$/, ` /FontDescriptor ${descId} 0 R >>`);
    newObjects.push({ id: objNum, bytes: makeObjBytes(objNum, patched) });
  }
  return {
    bytes: appendIncrementalObjects(pdfBytes, newObjects, nextId, trailer),
    embeddedCount: targets.length,
  };
}

function buildPdfUaXmp(
  title: string,
  preservePdfA: { part: string; conf: string } | null,
): Uint8Array {
  const pdfaNs = preservePdfA ? '\n      xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"' : "";
  const pdfaTags = preservePdfA
    ? `\n      <pdfaid:part>${escapeXml(preservePdfA.part)}</pdfaid:part>\n      <pdfaid:conformance>${escapeXml(preservePdfA.conf)}</pdfaid:conformance>`
    : "";
  const xml = [
    '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
    '  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '    <rdf:Description rdf:about=""',
    '      xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/"',
    `      xmlns:dc="http://purl.org/dc/elements/1.1/"${pdfaNs}>`,
    "      <pdfuaid:part>1</pdfuaid:part>",
    `      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(title)}</rdf:li></rdf:Alt></dc:title>${pdfaTags}`,
    "    </rdf:Description>",
    "  </rdf:RDF>",
    "</x:xmpmeta>",
    '<?xpacket end="w"?>',
  ].join("\n");
  return ASCII_ENC.encode(xml);
}

/**
 * Adds PDF/UA-1 logical structure tags (`/StructTreeRoot` -> `/Document` -> `/P` & `/Figure`),
 * `/MarkInfo << /Marked true >>`, `/Lang`, `/ViewerPreferences`, and XMP `pdfuaid:part=1`
 * via an incremental PDF update while preserving existing PDF/A metadata (#739).
 */
export function tagPdfForPdfUa(pdfBytes: Uint8Array, options: PdfUaTagOptions = {}): Uint8Array {
  const trailer = readClassicTrailer(pdfBytes);
  const objects = parseIndirectObjects(pdfBytes);
  let maxId = trailer.size - 1;
  let catalogDict = "<< /Type /Catalog >>";
  let existingXmp = "";
  for (const o of objects) {
    maxId = Math.max(maxId, o.objectNumber);
    const sp = splitObjectStream(o.bodyBytes);
    const dict = decodeLatin1Fast(sp ? o.bodyBytes.subarray(0, sp.dictEnd) : o.bodyBytes);
    if (o.objectNumber === trailer.rootNum) catalogDict = dict.trim();
    if (sp && /\/Type\s*\/Metadata\b|\/Subtype\s*\/XML\b/.test(dict)) {
      existingXmp = decodeLatin1Fast(o.bodyBytes.subarray(sp.dataStart, sp.dataEnd));
    }
  }

  const part = /<pdfaid:part>([^<]+)<\/pdfaid:part>/.exec(existingXmp)?.[1];
  const conf = /<pdfaid:conformance>([^<]+)<\/pdfaid:conformance>/.exec(existingXmp)?.[1];
  const preservePdfA = part && conf ? { part, conf } : null;
  const lang = (options.lang ?? "ko-KR").trim() || "ko-KR";
  const title = options.title ?? "Tagged PDF/UA Document";

  let nextId = maxId + 1;
  const structRootId = nextId++;
  const docElemId = nextId++;
  const newObjects: { id: number; bytes: Uint8Array }[] = [];
  const childIds: number[] = [];

  for (const text of options.paragraphs ?? [title]) {
    const pId = nextId++;
    childIds.push(pId);
    newObjects.push({
      id: pId,
      bytes: makeObjBytes(
        pId,
        `<< /Type /StructElem /S /P /P ${docElemId} 0 R /T (${escapePdfStr(text)}) >>`,
      ),
    });
  }
  for (const fig of options.figures ?? []) {
    const fId = nextId++;
    childIds.push(fId);
    newObjects.push({
      id: fId,
      bytes: makeObjBytes(
        fId,
        `<< /Type /StructElem /S /Figure /P ${docElemId} 0 R /Alt (${escapePdfStr(fig.alt)}) >>`,
      ),
    });
  }

  newObjects.push({
    id: docElemId,
    bytes: makeObjBytes(
      docElemId,
      `<< /Type /StructElem /S /Document /P ${structRootId} 0 R /K [${childIds.map((id) => `${id} 0 R`).join(" ")}] >>`,
    ),
  });
  newObjects.push({
    id: structRootId,
    bytes: makeObjBytes(structRootId, `<< /Type /StructTreeRoot /K [${docElemId} 0 R] >>`),
  });

  const metaId = nextId++;
  const xmpBytes = buildPdfUaXmp(title, preservePdfA);
  newObjects.push({
    id: metaId,
    bytes: makeStreamBytes(
      metaId,
      `<< /Type /Metadata /Subtype /XML /Length ${xmpBytes.byteLength} >>`,
      xmpBytes,
    ),
  });

  let nextCat = catalogDict;
  for (const key of ["/StructTreeRoot", "/MarkInfo", "/Lang", "/Metadata", "/ViewerPreferences"]) {
    nextCat = stripBalancedPdfDictEntry(nextCat, key).text;
  }
  nextCat = nextCat.replace(
    />>\s*$/,
    ` /StructTreeRoot ${structRootId} 0 R /MarkInfo << /Marked true >> /Lang (${escapePdfStr(lang)}) /ViewerPreferences << /DisplayDocTitle true >> /Metadata ${metaId} 0 R >>`,
  );
  newObjects.push({ id: trailer.rootNum, bytes: makeObjBytes(trailer.rootNum, nextCat) });

  return appendIncrementalObjects(pdfBytes, newObjects, nextId, trailer);
}
