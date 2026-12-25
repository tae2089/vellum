const ASCII = new TextEncoder();

function s15Fixed16(value: number): number {
  return Math.round(value * 65536) | 0;
}

function writeHeader(buf: Uint8Array, size: number): void {
  const view = new DataView(buf.buffer);
  view.setUint32(0, size, false);
  buf.set(ASCII.encode("lcms"), 4); // preferred CMM
  buf[8] = 2; // ICC v2.1
  buf[9] = 0x10;
  buf.set(ASCII.encode("mntr"), 12); // display device class
  buf.set(ASCII.encode("RGB "), 16); // color space
  buf.set(ASCII.encode("XYZ "), 20); // PCS
  // Date: 2026-01-01 00:00:00
  view.setUint16(24, 2026, false);
  view.setUint16(26, 1, false);
  view.setUint16(28, 1, false);
  buf.set(ASCII.encode("acsp"), 36); // signature
  buf.set(ASCII.encode("APPL"), 40); // primary platform
  // D50 illuminant XYZ (0.9642, 1.0000, 0.8249)
  view.setInt32(68, s15Fixed16(0.9642), false);
  view.setInt32(72, s15Fixed16(1.0), false);
  view.setInt32(76, s15Fixed16(0.8249), false);
}

function pad4(n: number): number {
  return (n + 3) & ~3;
}

function buildXyzTag(x: number, y: number, z: number): Uint8Array {
  const buf = new Uint8Array(20);
  const view = new DataView(buf.buffer);
  buf.set(ASCII.encode("XYZ "), 0);
  view.setInt32(8, s15Fixed16(x), false);
  view.setInt32(12, s15Fixed16(y), false);
  view.setInt32(16, s15Fixed16(z), false);
  return buf;
}

function buildTextTag(text: string): Uint8Array {
  const raw = ASCII.encode(`${text}\0`);
  const buf = new Uint8Array(pad4(8 + raw.length));
  buf.set(ASCII.encode("text"), 0);
  buf.set(raw, 8);
  return buf;
}

function buildDescTag(text: string): Uint8Array {
  const raw = ASCII.encode(`${text}\0`);
  // ICC v2 textDescriptionType: 'desc' + reserved(4) + asciiLen(4) + ascii + unicode(8) + scriptcode(67)
  const buf = new Uint8Array(pad4(12 + raw.length + 8 + 67));
  const view = new DataView(buf.buffer);
  buf.set(ASCII.encode("desc"), 0);
  view.setUint32(8, raw.length, false);
  buf.set(raw, 12);
  return buf;
}

function buildGammaCurveTag(gamma: number): Uint8Array {
  // ICC v2 curveType with count=1 encodes u8Fixed8Number gamma (2.2 -> 0x0233)
  const buf = new Uint8Array(16);
  const view = new DataView(buf.buffer);
  buf.set(ASCII.encode("curv"), 0);
  view.setUint32(8, 1, false);
  view.setUint16(12, Math.round(gamma * 256), false);
  return buf;
}

/**
 * Builds a compact, structurally valid ICC v2.1 sRGB display profile (`acsp`, 9 tags,
 * D50-adapted sRGB XYZ matrix, gamma 2.2 TRC) for PDF/A-2b `/OutputIntents` (#418).
 */
export function buildValidSrgbIccProfile(): Uint8Array {
  const desc = buildDescTag("sRGB IEC61966-2.1");
  const cprt = buildTextTag("Vellum Open Source MIT");
  const wtpt = buildXyzTag(0.9505, 1.0, 1.089);
  const rXyz = buildXyzTag(0.4361, 0.2225, 0.0139);
  const gXyz = buildXyzTag(0.3851, 0.7169, 0.0971);
  const bXyz = buildXyzTag(0.1431, 0.0606, 0.7141);
  const trc = buildGammaCurveTag(2.2);

  const uniqueTags: Array<{ sig: string; data: Uint8Array }> = [
    { sig: "desc", data: desc },
    { sig: "cprt", data: cprt },
    { sig: "wtpt", data: wtpt },
    { sig: "rXYZ", data: rXyz },
    { sig: "gXYZ", data: gXyz },
    { sig: "bXYZ", data: bXyz },
    { sig: "rTRC", data: trc },
  ];
  const entries: Array<{ sig: string; offset: number; size: number }> = [];
  let cursor = 128 + 4 + 9 * 12;
  let trcOffset = 0;
  for (const tag of uniqueTags) {
    if (tag.sig === "rTRC") trcOffset = cursor;
    entries.push({ sig: tag.sig, offset: cursor, size: tag.data.length });
    cursor += pad4(tag.data.length);
  }
  // Share identical gamma 2.2 curve payload across rTRC / gTRC / bTRC
  entries.push({ sig: "gTRC", offset: trcOffset, size: trc.length });
  entries.push({ sig: "bTRC", offset: trcOffset, size: trc.length });

  const buf = new Uint8Array(cursor);
  writeHeader(buf, cursor);
  const view = new DataView(buf.buffer);
  view.setUint32(128, entries.length, false);
  let tablePos = 132;
  for (const entry of entries) {
    buf.set(ASCII.encode(entry.sig), tablePos);
    view.setUint32(tablePos + 4, entry.offset, false);
    view.setUint32(tablePos + 8, entry.size, false);
    tablePos += 12;
  }
  for (const tag of uniqueTags) {
    const match = entries.find((e) => e.sig === tag.sig);
    if (match) buf.set(tag.data, match.offset);
  }
  return buf;
}
