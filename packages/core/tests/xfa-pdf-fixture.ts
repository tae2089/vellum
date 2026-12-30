export function buildXfaPdf(xfaXml: string): Uint8Array {
  const enc = (s: string) => new TextEncoder().encode(s);
  const xmlBytes = enc(xfaXml);
  const parts: Uint8Array[] = [];
  const offsets: number[] = [0];
  let cur = 0;
  const push = (b: Uint8Array) => {
    parts.push(b);
    cur += b.byteLength;
  };
  push(enc("%PDF-1.7\n"));
  const add = (id: number, body: Uint8Array[]) => {
    offsets[id] = cur;
    push(enc(`${id} 0 obj\n`));
    for (const b of body) push(b);
    push(enc("\nendobj\n"));
  };
  add(1, [enc("<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>")]);
  add(2, [enc("<< /Type /Pages /Kids [3 0 R] /Count 1 >>")]);
  add(3, [enc("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>")]);
  add(4, [enc("<< /Fields [] /XFA [(datasets) 5 0 R] >>")]);
  add(5, [enc(`<< /Length ${xmlBytes.byteLength} >>\nstream\n`), xmlBytes, enc("\nendstream")]);
  const xrefOff = cur;
  let xref = "xref\n0 6\n0000000000 65535 f \n";
  for (let i = 1; i <= 5; i++) xref += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
  push(enc(`${xref}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`));
  const out = new Uint8Array(cur);
  let p = 0;
  for (const part of parts) {
    out.set(part, p);
    p += part.byteLength;
  }
  return out;
}
