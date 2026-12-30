import { concatBytes } from "./pdf-crypto.js";
import { encodeRawLatin1 } from "./pdf-raw-latin1.js";

export function buildBasicPdf(
  buildObjects: (
    addText: (body: string) => number,
    addStream: (dict: string, data: Uint8Array) => number,
    replaceText: (id: number, body: string) => void,
  ) => number,
): Uint8Array {
  const objs: { id: number; bytes: Uint8Array }[] = [];
  let nextId = 1;
  const addText = (body: string): number => {
    const id = nextId++;
    objs.push({ id, bytes: encodeRawLatin1(`${id} 0 obj\n${body}\nendobj\n`) });
    return id;
  };
  const replaceText = (id: number, body: string): void => {
    const idx = objs.findIndex((o) => o.id === id);
    if (idx >= 0) objs[idx] = { id, bytes: encodeRawLatin1(`${id} 0 obj\n${body}\nendobj\n`) };
  };
  const addStream = (dict: string, data: Uint8Array): number => {
    const id = nextId++;
    objs.push({
      id,
      bytes: concatBytes([
        encodeRawLatin1(`${id} 0 obj\n${dict}\nstream\n`),
        data,
        encodeRawLatin1("\nendstream\nendobj\n"),
      ]),
    });
    return id;
  };
  const rootId = buildObjects(addText, addStream, replaceText);
  const header = encodeRawLatin1("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");
  const chunks: Uint8Array[] = [header];
  const offsets: number[] = [0];
  let cur = header.byteLength;
  for (const o of objs) {
    offsets[o.id] = cur;
    chunks.push(o.bytes);
    cur += o.bytes.byteLength;
  }
  const xrefOff = cur;
  let xref = `xref\n0 ${nextId}\n0000000000 65535 f \n`;
  for (let i = 1; i < nextId; i++) {
    xref += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${nextId} /Root ${rootId} 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`;
  chunks.push(encodeRawLatin1(xref));
  return concatBytes(chunks);
}
