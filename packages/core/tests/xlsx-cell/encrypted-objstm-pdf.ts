import { createHash } from "node:crypto";

/** The padding string of the PDF standard security handler. */
const PAD = Buffer.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a", "hex");

const md5 = (...parts: Buffer[]) => createHash("md5").update(Buffer.concat(parts)).digest();

function rc4(key: Buffer, data: Buffer): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i);
  const swap = (a: number, b: number) => {
    const x = s[a] as number;
    s[a] = s[b] as number;
    s[b] = x;
  };
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + (s[i] as number) + (key[i % key.length] as number)) & 255;
    swap(i, j);
  }
  let i = 0;
  let j = 0;
  return Buffer.from(
    data.map((byte) => {
      i = (i + 1) & 255;
      j = (j + (s[i] as number)) & 255;
      swap(i, j);
      return byte ^ (s[((s[i] as number) + (s[j] as number)) & 255] as number);
    }),
  );
}

/**
 * A PDF whose page, and annotations, sit in an object stream; RC4 encrypted with an empty user
 * password unless `encrypt` is false. `page` is added to the page dictionary; annotations become objects 7, 8, …
 */
export function encryptedObjectStreamPdf(
  page: string,
  annots: readonly string[] = [],
  { encrypt = true, padBytes = 0 } = {},
): Buffer {
  const owner = rc4(md5(PAD).subarray(0, 5), PAD);
  const id = Buffer.alloc(16, 0x41);
  const permissions = Buffer.from([0xfc, 0xff, 0xff, 0xff]);
  const key = md5(PAD, owner, permissions, id).subarray(0, 5);
  const hex = (b: Buffer) => `<${b.toString("hex")}>`;

  const numbers = [3, ...annots.map((_, i) => 7 + i)];
  const refs = annots.map((_, i) => `${7 + i} 0 R`).join(" ");
  const bodies = [
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 600] ${page} /Annots [${refs}] >>`,
    ...annots,
  ];
  let at = 0;
  const header = `${bodies
    .map((body, i) => {
      const pair = `${numbers[i]} ${at}`;
      at += body.length + 1;
      return pair;
    })
    .join(" ")} `;
  const content = Buffer.from(header + bodies.join(" "), "latin1");
  const streamKey = md5(key, Buffer.from([4, 0, 0, 0, 0])).subarray(0, 10);

  const chunks: Buffer[] = [];
  const offsets = new Map<number, number>();
  let length = 0;
  const push = (chunk: string | Buffer) => {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "latin1") : chunk;
    chunks.push(bytes);
    length += bytes.length;
  };
  const add = (number: number, body: string) => {
    offsets.set(number, length);
    push(`${number} 0 obj\n${body}\nendobj\n`);
  };
  push("%PDF-1.7\n");
  // A comment makes the file large; readers skip it.
  if (padBytes) push(`%${" ".repeat(padBytes)}\n`);
  add(1, "<< /Type /Catalog /Pages 2 0 R >>");
  add(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  offsets.set(4, length);
  push(
    `4 0 obj\n<< /Type /ObjStm /N ${bodies.length} /First ${header.length} /Length ${content.length} >>\nstream\n`,
  );
  push(encrypt ? rc4(streamKey, content) : content);
  push("\nendstream\nendobj\n");
  add(5, `<< /Filter /Standard /V 1 /R 2 /O ${hex(owner)} /U ${hex(rc4(key, PAD))} /P -4 >>`);
  const size = 7 + annots.length;
  const security = encrypt ? ` /Encrypt 5 0 R /ID [${hex(id)} ${hex(id)}]` : "";
  offsets.set(6, length);
  const row = (type: number, field: number, last: number) =>
    Buffer.from([
      type,
      (field >>> 24) & 255,
      (field >> 16) & 255,
      (field >> 8) & 255,
      field & 255,
      0,
      last,
    ]);
  const rows = Buffer.concat(
    Array.from({ length: size }, (_, n) => {
      const packed = numbers.indexOf(n);
      if (packed >= 0) return row(2, 4, packed);
      return n === 0 ? row(0, 0, 0) : row(1, offsets.get(n) ?? 0, 0);
    }),
  );
  push(
    `6 0 obj\n<< /Type /XRef /Size ${size} /Root 1 0 R${security} /W [1 4 2] /Length ${rows.length} >>\nstream\n`,
  );
  push(rows);
  push(`\nendstream\nendobj\nstartxref\n${offsets.get(6)}\n%%EOF\n`);
  return Buffer.concat(chunks);
}
