/** The binary frames the Office parsers return, for tests that stand in for `vellum_core.wasm`. */

const encoder = new TextEncoder();

function frame(magic: string, lengths: number[], parts: Uint8Array[]): Uint8Array {
  const size = 4 + lengths.length * 4 + parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  out.set(encoder.encode(magic));
  const view = new DataView(out.buffer);
  lengths.forEach((length, i) => {
    view.setUint32(4 + i * 4, length, true);
  });
  let at = 4 + lengths.length * 4;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** A DOCX (`VDW1`) or PPTX (`VPW1`) envelope with no media. */
export function officeFrame(magic: "VDW1" | "VPW1", envelope: unknown): Uint8Array {
  const json = encoder.encode(JSON.stringify(envelope));
  return frame(magic, [json.length], [json, new Uint8Array(4)]);
}

/** A workbook (`VXW1`) envelope; `values` are string cells down the first column. */
export function xlsxFrame(meta: unknown, values: string[] = []): Uint8Array {
  const json = encoder.encode(JSON.stringify(meta));
  const pool = encoder.encode(values.join(""));
  const pad = new Uint8Array((8 - ((12 + json.length + pool.length) % 8)) % 8);
  const cells = new Uint32Array(values.length * 12);
  let offset = 0;
  values.forEach((value, row) => {
    // row, column, flags (a shared string with a value), no style, then the value's place.
    cells.set([row, 0, 1 | 8, 0xffff_ffff, 0, offset, value.length], row * 12);
    offset += value.length;
  });
  return frame("VXW1", [json.length, pool.length], [json, pool, pad, new Uint8Array(cells.buffer)]);
}
