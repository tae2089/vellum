import { deflateSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { decodeXmlEntities as decodeDocxXmlEntities } from "../src/adapters/docx/docx-xml.js";
import {
  decodeXmlEntities,
  decodeXmlNumericEntity,
  enMessages,
  extractPdfAttachments,
  koMessages,
  LwwAnnotationMap,
  listPdfAttachments,
  MAX_CRDT_FUTURE_SKEW_MS,
  MAX_CRDT_PAYLOAD_BYTES,
  MAX_PRESENCE_NAME_LENGTH,
  MAX_PRESENCE_PAGE_INDEX,
  MAX_PRESENCE_USERS,
  PdfWorkerPool,
  PresenceTracker,
  parseXfaXml,
  RangeChunkReader,
  redactUrlForError,
  resolveDocumentSource,
  sanitizePdfDocument,
  tableToCsv,
  VellumError,
  WebFontLoader,
} from "../src/index.js";
import { parseIndirectObjects } from "../src/pdf-object-parser.js";
import { extractPdfASourceMetadata } from "../src/pdfa-metadata.js";

function buildClassicPdf(
  objects: ReadonlyArray<{ id: number; body: string; stream?: Uint8Array }>,
  rootId = 1,
): Uint8Array {
  const parts: Uint8Array[] = [];
  const enc = new TextEncoder();
  const pushText = (s: string) => parts.push(enc.encode(s));
  pushText("%PDF-1.7\n");
  const offsets = new Map<number, number>();
  let cursor = parts.reduce((a, b) => a + b.byteLength, 0);
  let maxId = rootId;
  for (const obj of objects) {
    maxId = Math.max(maxId, obj.id);
    offsets.set(obj.id, cursor);
    if (obj.stream) {
      const head = enc.encode(`${obj.id} 0 obj\n${obj.body}\nstream\n`);
      const tail = enc.encode("\nendstream\nendobj\n");
      parts.push(head, obj.stream, tail);
      cursor += head.byteLength + obj.stream.byteLength + tail.byteLength;
    } else {
      const chunk = enc.encode(`${obj.id} 0 obj\n${obj.body}\nendobj\n`);
      parts.push(chunk);
      cursor += chunk.byteLength;
    }
  }
  const xrefOff = cursor;
  pushText(`xref\n0 ${maxId + 1}\n0000000000 65535 f \n`);
  for (let i = 1; i <= maxId; i++) {
    const off = offsets.get(i);
    pushText(
      off === undefined ? "0000000000 65535 f \n" : `${String(off).padStart(10, "0")} 00000 n \n`,
    );
  }
  pushText(`trailer\n<< /Size ${maxId + 1} /Root ${rootId} 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`);
  const total = parts.reduce((a, b) => a + b.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

describe("PR 17 security hardening (#947, #948, #949, #950, #961, #964, #989, #990)", () => {
  it("neutralizes spreadsheet formulas in CSV while preserving plain signed numbers (#947)", () => {
    const table = {
      pageIndex: 0,
      headers: ["Formula", "Number", "Date", "Text"],
      rows: [
        ["=SUM(A1:A2)", "-42.5", "2026-12-25", "+100"],
        ["@cmd|calc", "+1+2", "\tsecret", "\rnewline"],
      ],
    };
    const csv = tableToCsv(table);
    expect(csv).toContain("'=SUM(A1:A2)");
    expect(csv).toContain(",-42.5,2026-12-25,+100");
    expect(csv).toContain("'@cmd|calc");
    expect(csv).toContain("'+1+2");
    expect(csv).toContain("'\tsecret");
    expect(csv).toContain('"');

    const raw = tableToCsv(table, { neutralizeFormulas: false });
    expect(raw).toContain("=SUM(A1:A2)");
    expect(raw).not.toContain("'=SUM(A1:A2)");
  });

  it("validates remote CRDT records and presence bounds (#948)", () => {
    const now = 1_700_000_000_000;
    const map = new LwwAnnotationMap<{ note: string }>("local");
    const rejected = map.merge(
      [
        {
          id: "",
          clock: { timestamp: now, replicaId: "a" },
          deleted: false,
          payload: { note: "x" },
        },
        {
          id: "bad-ts",
          clock: { timestamp: Number.NaN, replicaId: "a" },
          deleted: false,
          payload: { note: "x" },
        },
        {
          id: "future-ts",
          clock: { timestamp: now + MAX_CRDT_FUTURE_SKEW_MS + 10_000, replicaId: "a" },
          deleted: false,
          payload: { note: "x" },
        },
        {
          id: "oversize",
          clock: { timestamp: now, replicaId: "a" },
          deleted: false,
          payload: { note: "a".repeat(MAX_CRDT_PAYLOAD_BYTES + 10) },
        },
        {
          id: "valid-1",
          clock: { timestamp: now, replicaId: "remote" },
          deleted: false,
          payload: { note: "ok" },
        },
      ],
      now,
    );
    expect(rejected).toBe(1);
    expect(map.getLastRejectedCount()).toBe(4);
    expect(map.get("valid-1")?.payload.note).toBe("ok");

    const presence = new PresenceTracker();
    for (let i = 0; i < MAX_PRESENCE_USERS + 25; i++) {
      presence.joinOrUpdate(
        {
          userId: `u-${i}`,
          name: `User-${"X".repeat(120)}`,
          color: "#2563eb",
          pageIndex: MAX_PRESENCE_PAGE_INDEX + 999,
          lastSeenMs: now + 999_999,
        },
        now,
      );
    }
    expect(presence.getUserCount()).toBe(MAX_PRESENCE_USERS);
    const sample = presence.getUsers()[0];
    expect(sample?.name.length).toBe(MAX_PRESENCE_NAME_LENGTH);
    expect(sample?.pageIndex).toBe(MAX_PRESENCE_PAGE_INDEX);
    expect(sample?.lastSeenMs).toBe(now);
    expect(presence.pruneStale(now + 60_000, 30_000).length).toBe(MAX_PRESENCE_USERS);
  });

  it("redacts query strings, fragments, and credentials in fetch and font errors (#949)", async () => {
    const secretUrl = "https://user:pass@cdn.example.com/docs/report.pdf?token=secret123#page=4";
    expect(redactUrlForError(secretUrl)).toBe("https://cdn.example.com/docs/report.pdf");
    expect(redactUrlForError("https://a:b@example.com/x?k=v#h")).toBe("https://example.com/x");

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("nope", { status: 403, statusText: "Forbidden" }));
    try {
      await expect(resolveDocumentSource(secretUrl)).rejects.toThrow(VellumError);
      try {
        await resolveDocumentSource(secretUrl);
        expect.unreachable("expected resolveDocumentSource to throw");
      } catch (err) {
        expect(err).toBeInstanceOf(VellumError);
        const verr = err as VellumError;
        expect(verr.message).not.toContain("secret123");
        expect(verr.message).not.toContain("user:pass");
        expect(verr.message).not.toContain("#page=4");
        expect(verr.details?.url).toBe("https://cdn.example.com/docs/report.pdf");
      }
    } finally {
      fetchSpy.mockRestore();
    }

    const reader = new RangeChunkReader({
      url: secretUrl,
      fetchImpl: async () => new Response("err", { status: 500, statusText: "Error" }),
    });
    try {
      await reader.init();
      expect.unreachable("expected RangeChunkReader.init to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(VellumError);
      const verr = err as VellumError;
      expect(verr.message).not.toContain("secret123");
      expect(verr.details?.url).toBe("https://cdn.example.com/docs/report.pdf");
    }

    const loader = new WebFontLoader({
      maxFontFileBytes: 4,
      fetchImpl: async (input) => {
        const u = String(input);
        if (u.endsWith("/fonts.json")) {
          return new Response(
            JSON.stringify({
              fontList: [{ id: "demo", family: "Demo", file: "demo.woff2?sig=fontsecret" }],
            }),
            { status: 200 },
          );
        }
        return new Response(new Uint8Array(16), { status: 200 });
      },
    });
    const res = await loader.loadFontsForDocument(["Demo"], "https://cdn.example.com/fonts");
    expect(res.warnings?.join(" ") ?? "").not.toContain("fontsecret");
    expect(res.warnings?.join(" ") ?? "").toContain("https://cdn.example.com/fonts/demo.woff2");
  });

  it("provides ko/en regex limit exceeded messages (#950)", () => {
    expect(enMessages.ui.regexLimitExceeded.length).toBeGreaterThan(10);
    expect(koMessages.ui.regexLimitExceeded.length).toBeGreaterThan(10);
  });

  it("enforces worker pool maxQueueSize while preserving accepted tasks and priority (#961)", async () => {
    const order: string[] = [];
    const resolvers = new Map<string, () => void>();
    const pool = new PdfWorkerPool({
      size: 1,
      maxQueueSize: 2,
      createWorker: () => ({ terminate: vi.fn() }),
    });
    const makeTask = (label: string) => () =>
      new Promise<string>((resolve) => {
        order.push(`start:${label}`);
        resolvers.set(label, () => {
          order.push(`done:${label}`);
          resolve(label);
        });
      });

    const t1 = pool.enqueue(makeTask("running"), { priority: "normal" });
    const t2 = pool.enqueue(makeTask("low"), { priority: "low" });
    const t3 = pool.enqueue(makeTask("high"), { priority: "high" });
    await expect(pool.enqueue(makeTask("overflow"))).rejects.toThrow(/queue limit/i);

    expect(pool.getStats().busyWorkers).toBe(1);
    expect(pool.getStats().pendingCount).toBe(2);

    resolvers.get("running")?.();
    await t1;
    // High-priority queued task starts before low-priority task.
    await vi.waitFor(() => expect(resolvers.has("high")).toBe(true));
    resolvers.get("high")?.();
    await t3;
    await vi.waitFor(() => expect(resolvers.has("low")).toBe(true));
    resolvers.get("low")?.();
    await t2;

    expect(order).toEqual([
      "start:running",
      "done:running",
      "start:high",
      "done:high",
      "start:low",
      "done:low",
    ]);
    pool.dispose();
  });

  it("strips /AcroForm and /XFA in sanitize forms category and warns on annotations-only (#964)", () => {
    const pdf = buildClassicPdf([
      { id: 1, body: "<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>" },
      { id: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
      { id: 3, body: "<< /Type /Page /Parent 2 0 R /Annots [5 0 R] >>" },
      { id: 4, body: "<< /Fields [5 0 R] /XFA 6 0 R >>" },
      { id: 5, body: "<< /Type /Annot /Subtype /Widget /T (SSN) /V (123-45-6789) >>" },
      { id: 6, body: "<< /Type /XFA /Length 4 >>", stream: new TextEncoder().encode("<x/>") },
    ]);

    const annotOnly = sanitizePdfDocument(pdf, { categories: ["annotations"] });
    expect(annotOnly.warnings?.length).toBeGreaterThan(0);
    expect(new TextDecoder("latin1").decode(annotOnly.bytes)).toContain("/AcroForm");

    const full = sanitizePdfDocument(pdf);
    const outText = new TextDecoder("latin1").decode(full.bytes);
    expect(full.removedCategories).toContain("forms");
    expect(outText).not.toContain("/AcroForm");
    expect(outText).not.toContain("/XFA");
    expect(outText).not.toContain("123-45-6789");
  });

  it("enforces decompression size limits on PDF attachments and lists metadata lazily (#989)", async () => {
    const bombPlain = new Uint8Array(200_000);
    const bombCompressed = new Uint8Array(deflateSync(bombPlain));
    const pdf = buildClassicPdf([
      {
        id: 1,
        body: "<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(bomb.bin) 3 0 R] >> >> >>",
      },
      { id: 2, body: "<< /Type /Pages /Kids [] /Count 0 >>" },
      { id: 3, body: "<< /Type /Filespec /F (bomb.bin) /EF << /F 4 0 R >> >>" },
      {
        id: 4,
        body: `<< /Type /EmbeddedFile /Filter /FlateDecode /Length ${bombCompressed.byteLength} >>`,
        stream: bombCompressed,
      },
    ]);

    const metas = listPdfAttachments(pdf);
    expect(metas).toHaveLength(1);
    expect(metas[0]?.fileName).toBe("bomb.bin");
    expect(metas[0]?.compressed).toBe(true);
    expect(metas[0]?.compressedSize).toBe(bombCompressed.byteLength);

    const extracted = await extractPdfAttachments(pdf, { maxAttachmentBytes: 4096 });
    expect(extracted).toHaveLength(1);
    expect(extracted[0]?.data.byteLength).toBe(0);
    expect(extracted[0]?.skippedReason).toContain("size limit");
  });

  it("validates XML numeric character references across shared decoder and consumers (#990)", () => {
    expect(decodeXmlNumericEntity(0x110000)).toBe("\uFFFD");
    expect(decodeXmlNumericEntity(0xd800)).toBe("\uFFFD");
    expect(decodeXmlNumericEntity(0x00)).toBe("\uFFFD");
    expect(decodeXmlNumericEntity(0x09)).toBe("\t");
    expect(decodeXmlEntities("A&#x110000;B&#55296;C&#0;D&#65;")).toBe("A\uFFFDB\uFFFDC\uFFFDDA");
    expect(decodeDocxXmlEntities("&#x110000;&#xDFFF;ok")).toBe("\uFFFD\uFFFDok");

    const xfa = parseXfaXml(
      '<template><field name="f1"><caption>T&#x110000;</caption><value><text>ok&#xD800;!</text></value></field></template>',
    );
    expect(xfa.isXfa).toBe(true);
    expect(xfa.fields[0]?.caption).toBe("T\uFFFD");
    expect(xfa.fields[0]?.value).toBe("ok\uFFFD!");

    const xmpBytes = new TextEncoder().encode(
      "<dc:title><rdf:li>Hi&#x110000;!</rdf:li></dc:title>",
    );
    const pdfa = buildClassicPdf([
      { id: 1, body: "<< /Type /Catalog /Metadata 2 0 R >>" },
      {
        id: 2,
        body: `<< /Type /Metadata /Length ${xmpBytes.byteLength} >>`,
        stream: xmpBytes,
      },
    ]);
    const objects = parseIndirectObjects(pdfa);
    const meta = extractPdfASourceMetadata(new TextDecoder("latin1").decode(pdfa), objects, 1);
    expect(meta.title).toBe("Hi\uFFFD!");
  });
});
