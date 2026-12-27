import { describe, expect, it } from "vitest";
import {
  EMAIL_WARNINGS,
  EmailDocumentAdapter,
  parseEmailBytes,
  parseEmailHeaders,
  sanitizeEmailHtml,
} from "../src/adapters/email-adapter.js";
import {
  MAX_EMAIL_BODY_CHARS,
  MAX_EMAIL_HEADER_BLOCK_CHARS,
  MAX_EMAIL_HEADER_LINE_CHARS,
  MAX_EMAIL_HTML_INPUT_CHARS,
  MAX_EMAIL_PAGES,
} from "../src/adapters/email-limits.js";
import { decodeRfc2047Word, extractRfc2231Param } from "../src/adapters/email-mime-decode.js";
import { paginateEmailWithStats } from "../src/adapters/email-parser.js";
import { parseMsgCfbf } from "../src/adapters/msg-cfbf-guard.js";
import { parseMsgBytes } from "../src/adapters/msg-parser.js";

const ENC = new TextEncoder();

function encodeUtf16LeZ(str: string): Uint8Array {
  const out = new Uint8Array((str.length + 1) * 2);
  const v = new DataView(out.buffer);
  for (let i = 0; i < str.length; i++) v.setUint16(i * 2, str.charCodeAt(i), true);
  return out;
}

/** Builds a valid minimal OLE2 CFBF v3 `.msg` container (512B sectors). */
function buildSyntheticMsg(
  streams: Array<{ name: string; data: Uint8Array; folder?: string }>,
): Uint8Array {
  const SECT = 512;
  const ENDOFCHAIN = 0xfffffffe;
  const NOSTREAM = 0xffffffff;
  const FREESECT = 0xffffffff;
  const FATSECT = 0xfffffffd;

  const dirs = [
    {
      name: "Root Entry",
      type: 5,
      leftId: NOSTREAM,
      rightId: NOSTREAM,
      childId: 1,
      startSector: ENDOFCHAIN,
      size: 0,
    },
  ];
  const fat: number[] = [];
  const sectors: Uint8Array[] = [];
  const alloc = (data: Uint8Array): number => {
    const start = sectors.length;
    const count = Math.max(1, Math.ceil(data.byteLength / SECT));
    for (let i = 0; i < count; i++) {
      const s = new Uint8Array(SECT);
      s.set(data.subarray(i * SECT, Math.min(data.byteLength, (i + 1) * SECT)), 0);
      sectors.push(s);
      fat.push(i + 1 < count ? start + i + 1 : ENDOFCHAIN);
    }
    return start;
  };
  const linkChain = (ids: number[]) => {
    for (let i = 0; i < ids.length - 1; i++) {
      const rec = dirs[ids[i] ?? 0];
      if (rec) rec.rightId = ids[i + 1] ?? NOSTREAM;
    }
  };

  const rootChildren: number[] = [];
  const folders = new Map<string, typeof streams>();
  for (const s of streams) {
    if (s.folder) {
      const list = folders.get(s.folder) ?? [];
      list.push(s);
      folders.set(s.folder, list);
      continue;
    }
    rootChildren.push(dirs.length);
    dirs.push({
      name: s.name,
      type: 2,
      leftId: NOSTREAM,
      rightId: NOSTREAM,
      childId: NOSTREAM,
      startSector: alloc(s.data),
      size: s.data.byteLength,
    });
  }
  for (const [folderName, list] of folders.entries()) {
    const folderIdx = dirs.length;
    rootChildren.push(folderIdx);
    dirs.push({
      name: folderName,
      type: 1,
      leftId: NOSTREAM,
      rightId: NOSTREAM,
      childId: folderIdx + 1,
      startSector: ENDOFCHAIN,
      size: 0,
    });
    const childIds: number[] = [];
    for (const s of list) {
      childIds.push(dirs.length);
      dirs.push({
        name: s.name,
        type: 2,
        leftId: NOSTREAM,
        rightId: NOSTREAM,
        childId: NOSTREAM,
        startSector: alloc(s.data),
        size: s.data.byteLength,
      });
    }
    linkChain(childIds);
  }
  linkChain(rootChildren);

  const dirBytes = new Uint8Array(Math.ceil((dirs.length * 128) / SECT) * SECT);
  const dv = new DataView(dirBytes.buffer);
  dirs.forEach((d, idx) => {
    const base = idx * 128;
    const nb = encodeUtf16LeZ(d.name);
    dirBytes.set(nb.subarray(0, 64), base);
    dv.setUint16(base + 64, Math.min(64, nb.byteLength), true);
    dirBytes[base + 66] = d.type;
    dirBytes[base + 67] = 1;
    dv.setUint32(base + 68, d.leftId, true);
    dv.setUint32(base + 72, d.rightId, true);
    dv.setUint32(base + 76, d.childId, true);
    dv.setUint32(base + 116, d.startSector, true);
    dv.setUint32(base + 120, d.size, true);
  });

  const dirStart = alloc(dirBytes);
  let fatCount = Math.max(1, Math.ceil(fat.length / 128));
  while (Math.ceil((fat.length + fatCount) / 128) > fatCount) fatCount += 1;
  const fatSectorIndices: number[] = [];
  for (let f = 0; f < fatCount; f++) {
    fatSectorIndices.push(sectors.length);
    fat.push(FATSECT);
    sectors.push(new Uint8Array(SECT));
  }
  for (let f = 0; f < fatCount; f++) {
    const s = sectors[fatSectorIndices[f] ?? 0];
    if (!s) continue;
    const fv = new DataView(s.buffer);
    for (let i = 0; i < 128; i++) fv.setUint32(i * 4, fat[f * 128 + i] ?? FREESECT, true);
  }

  const out = new Uint8Array((1 + sectors.length) * SECT);
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  const hv = new DataView(out.buffer);
  hv.setUint16(24, 0x003e, true);
  hv.setUint16(26, 3, true);
  hv.setUint16(28, 0xfffe, true);
  hv.setUint16(30, 9, true);
  hv.setUint16(32, 6, true);
  hv.setUint32(44, fatCount, true);
  hv.setUint32(48, dirStart, true);
  hv.setUint32(56, 4096, true);
  hv.setUint32(60, ENDOFCHAIN, true);
  hv.setUint32(68, ENDOFCHAIN, true);
  for (let i = 0; i < 109; i++) {
    hv.setUint32(76 + i * 4, fatSectorIndices[i] ?? FREESECT, true);
  }
  sectors.forEach((s, i) => {
    out.set(s, (1 + i) * SECT);
  });
  return out;
}

function buildMultiAttachEml(body: string, attachmentNames: string[]): Uint8Array {
  const lines = [
    "Subject: Attachment Privacy Review",
    "From: sender@example.test",
    "To: reviewer@example.test",
    "Cc: audit@example.test",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="BOUND"',
    "",
    "--BOUND",
    "Content-Type: text/plain; charset=utf-8",
    "",
    body,
  ];
  for (const name of attachmentNames) {
    lines.push(
      "--BOUND",
      "Content-Type: application/pdf",
      `Content-Disposition: attachment; filename="${name}"`,
      "Content-Transfer-Encoding: base64",
      "",
      btoa(`%PDF-1.7 ${name}`),
    );
  }
  lines.push("--BOUND--", "");
  return ENC.encode(lines.join("\r\n"));
}

describe("Phase 103-1 — #1247 attachment count-only option", () => {
  it("supports 0 and multiple attachments in EML independently from #920 address hiding", async () => {
    const emlZero = buildMultiAttachEml("No files attached.", []);
    const zeroDefault = new EmailDocumentAdapter();
    await zeroDefault.load({ bytes: emlZero, fileName: "z.eml", mimeType: "message/rfc822" }, {});
    expect((await zeroDefault.getPageText(0)).fullText).not.toContain("Attachments:");

    const zeroCount = new EmailDocumentAdapter({ showAttachmentCountOnly: true });
    await zeroCount.load({ bytes: emlZero, fileName: "z.eml", mimeType: "message/rfc822" }, {});
    const zeroText = (await zeroCount.getPageText(0)).fullText;
    expect(zeroText).toContain("Attachments: 0");
    expect(zeroText).toContain("sender@example.test");

    const emlMulti = buildMultiAttachEml("Body mentions secret-doc.pdf explicitly.", [
      "secret-doc.pdf",
      "internal-budget.xlsx",
    ]);
    const originalCopy = emlMulti.slice();

    // Default preserves individual names and sizes
    const defAdapter = new EmailDocumentAdapter();
    await defAdapter.load({ bytes: emlMulti, fileName: "m.eml", mimeType: "message/rfc822" }, {});
    const defText = (await defAdapter.getPageText(0)).fullText;
    expect(defText).toContain("secret-doc.pdf");
    expect(defText).toContain("internal-budget.xlsx");
    expect((await defAdapter.search("internal-budget.xlsx")).matches.length).toBeGreaterThan(0);

    // Count-only ON, address hiding OFF: hides attachment list names/sizes, keeps addresses & body mention
    const countOnly = new EmailDocumentAdapter({ showAttachmentCountOnly: true });
    await countOnly.load({ bytes: emlMulti, fileName: "m.eml", mimeType: "message/rfc822" }, {});
    const countText = (await countOnly.getPageText(0)).fullText;
    expect(countText).toContain("Attachments: 2");
    expect(countText).toContain("sender@example.test");
    expect(countText).not.toContain("internal-budget.xlsx");
    expect(countText).toContain("Body mentions secret-doc.pdf explicitly.");
    expect((await countOnly.search("internal-budget.xlsx")).matches).toHaveLength(0);
    expect((await countOnly.search("Attachments: 2")).matches.length).toBe(1);
    expect(emlMulti).toEqual(originalCopy);

    // Both ON: hides both addresses and attachment names/sizes
    const both = new EmailDocumentAdapter({
      hideAddressHeaders: true,
      showAttachmentCountOnly: true,
    });
    await both.load({ bytes: emlMulti, fileName: "m.eml", mimeType: "message/rfc822" }, {});
    const bothText = (await both.getPageText(0)).fullText;
    expect(bothText).toContain("Attachments: 2");
    expect(bothText).not.toContain("sender@example.test");
    expect(bothText).not.toContain("reviewer@example.test");
    expect(bothText).not.toContain("internal-budget.xlsx");
    expect(bothText).toContain("Body mentions secret-doc.pdf explicitly.");

    // Address hiding ON, count-only OFF: keeps attachment names
    const addrOnly = new EmailDocumentAdapter({ hideAddressHeaders: true });
    await addrOnly.load({ bytes: emlMulti, fileName: "m.eml", mimeType: "message/rfc822" }, {});
    const addrText = (await addrOnly.getPageText(0)).fullText;
    expect(addrText).not.toContain("sender@example.test");
    expect(addrText).toContain("internal-budget.xlsx");
  });

  it("applies count-only and address hiding consistently to synthetic MSG", async () => {
    const msg = buildSyntheticMsg([
      { name: "__substg1.0_0037001F", data: encodeUtf16LeZ("MSG 검토 요청") },
      { name: "__substg1.0_0C1A001F", data: encodeUtf16LeZ("홍길동") },
      { name: "__substg1.0_0C1F001F", data: encodeUtf16LeZ("hong@example.test") },
      { name: "__substg1.0_0E04001F", data: encodeUtf16LeZ("kim@example.test") },
      { name: "__substg1.0_1000001F", data: encodeUtf16LeZ("본문에 적힌 guide.pdf 참고") },
      {
        folder: "__attach_version1.0_#00000000",
        name: "__substg1.0_3707001F",
        data: encodeUtf16LeZ("guide.pdf"),
      },
      {
        folder: "__attach_version1.0_#00000000",
        name: "__substg1.0_37010102",
        data: new Uint8Array(256),
      },
      {
        folder: "__attach_version1.0_#00000001",
        name: "__substg1.0_3707001F",
        data: encodeUtf16LeZ("salary-sheet.xlsx"),
      },
      {
        folder: "__attach_version1.0_#00000001",
        name: "__substg1.0_37010102",
        data: new Uint8Array(512),
      },
    ]);

    const adapter = new EmailDocumentAdapter({
      hideAddressHeaders: true,
      showAttachmentCountOnly: true,
    });
    await adapter.load(
      { bytes: msg, fileName: "review.msg", mimeType: "application/vnd.ms-outlook" },
      {},
    );
    const text = (await adapter.getPageText(0)).fullText;
    expect(text).toContain("Attachments: 2");
    expect(text).toContain("본문에 적힌 guide.pdf 참고");
    expect(text).not.toContain("salary-sheet.xlsx");
    expect(text).not.toContain("hong@example.test");
    expect((await adapter.search("salary-sheet.xlsx")).matches).toHaveLength(0);
    expect((await adapter.search("guide.pdf")).matches.length).toBe(1);
    expect(
      (
        await adapter.load(
          {
            bytes: buildSyntheticMsg([
              { name: "__substg1.0_0037001F", data: encodeUtf16LeZ("No Attach MSG") },
              { name: "__substg1.0_1000001F", data: encodeUtf16LeZ("Empty") },
            ]),
            fileName: "empty.msg",
            mimeType: "application/vnd.ms-outlook",
          },
          {},
        )
      ).pageCount,
    ).toBe(1);
    expect((await adapter.getPageText(0)).fullText).toContain("Attachments: 0");
  });
});

describe("Phase 103-1 — #1286 Outlook MSG CFBF structure validation", () => {
  const validMsg = () =>
    buildSyntheticMsg([
      { name: "__substg1.0_0037001F", data: encodeUtf16LeZ("Valid MSG") },
      { name: "__substg1.0_1000001F", data: encodeUtf16LeZ("Hello valid Outlook message.") },
    ]);

  it("opens valid MSG cleanly with no warnings", async () => {
    const msg = validMsg();
    const doc = parseMsgCfbf(msg);
    expect(doc.entries.length).toBeGreaterThanOrEqual(2);
    const parsed = parseEmailBytes(msg, "valid.msg");
    expect(parsed.warnings).toBeUndefined();
    expect(parsed.bodyText).toBe("Hello valid Outlook message.");
  });

  it("rejects mismatched sector counts, out-of-bounds indices, cycles, and oversized streams", () => {
    const badCases: Array<[string, (b: Uint8Array) => void]> = [
      ["bad byte order", (b) => new DataView(b.buffer).setUint16(28, 0x1234, true)],
      ["bad version/shift", (b) => new DataView(b.buffer).setUint16(30, 12, true)],
      ["FAT count > file sectors", (b) => new DataView(b.buffer).setUint32(44, 99, true)],
      ["v3 nonzero dir sectors", (b) => new DataView(b.buffer).setUint32(40, 1, true)],
      ["firstDirSector OOB", (b) => new DataView(b.buffer).setUint32(48, 999, true)],
      [
        "DIFAT cycle",
        (b) => {
          const dv = new DataView(b.buffer);
          dv.setUint32(44, 110, true);
          dv.setUint32(68, 0, true);
          dv.setUint32(72, 1, true);
        },
      ],
      [
        "FAT chain cycle",
        (b) => {
          const dv = new DataView(b.buffer);
          const fatSector = dv.getUint32(76, true);
          const dirStart = dv.getUint32(48, true);
          dv.setUint32((1 + fatSector) * 512 + dirStart * 4, dirStart, true);
        },
      ],
      [
        "directory cycle",
        (b) => {
          const dv = new DataView(b.buffer);
          const dirStart = dv.getUint32(48, true);
          const entry1Off = (1 + dirStart) * 512 + 128;
          dv.setUint32(entry1Off + 72, 1, true); // rightId points to self
        },
      ],
      [
        "stream size > file size",
        (b) => {
          const dv = new DataView(b.buffer);
          const dirStart = dv.getUint32(48, true);
          const entry1Off = (1 + dirStart) * 512 + 128;
          dv.setUint32(entry1Off + 120, b.byteLength + 1024, true);
        },
      ],
    ];

    for (const [label, mutate] of badCases) {
      const broken = validMsg();
      mutate(broken);
      expect(() => parseMsgCfbf(broken), label).toThrow();
      const parsed = parseEmailBytes(broken, "corrupt.msg");
      expect(parsed.warnings, label).toContain(EMAIL_WARNINGS.msgCorrupt);
      expect(parsed.bodyText.length, label).toBeGreaterThan(0);
    }
  });

  it("enforces cumulative read-byte cap and surfaces warning", () => {
    const msg = validMsg();
    expect(() => parseMsgCfbf(msg, { maxReadBytes: 256 })).toThrow();
    const parsed = parseMsgBytes(msg, "capped.msg", undefined, { maxReadBytes: 256 });
    expect(parsed.warnings).toContain(EMAIL_WARNINGS.msgReadLimit);
    expect(parsed.bodyText).toContain("read limit");
  });
});

describe("Phase 103-1 — #1290 linear HTML sanitization & #1615 links/lists/tables", () => {
  it("runs strictly linearly (O(n)) on adversarial unclosed markup", () => {
    const payloads = [
      (n: number) => "<!-- unclosed ".repeat(n),
      (n: number) => "<script>alert(1)".repeat(n),
      (n: number) => "<a href='x' ".repeat(n),
      (n: number) => "&unknownentity".repeat(n),
    ];
    for (const make of payloads) {
      const small = sanitizeEmailHtml(make(250));
      const large = sanitizeEmailHtml(make(1000));
      const ratio = large.steps / Math.max(1, small.steps);
      expect(ratio).toBeLessThan(5.0);
    }
  });

  it("preserves safe link URLs, blocks dangerous schemes, formats lists & tables", async () => {
    const html = [
      '<p>Visit <a href="https://example.com/docs">Docs</a> or ',
      '<a href="mailto:help@example.com">Email</a> or ',
      '<a href="https://example.com/same">https://example.com/same</a>.</p>',
      '<p><a href="javascript:alert(1)">BadJS</a> and ',
      '<a href="java\tscript:alert(2)">TabJS</a> and ',
      '<a href="data:text/html,<script>1</script>">BadData</a></p>',
      "<ul><li>one</li><li>two</li></ul>",
      '<ol start="3"><li>third</li><li>fourth</li></ol>',
      "<table><tr><th>H1</th><th>H2</th></tr><tr><td>A1</td><td>B1</td></tr></table>",
      "<p><b>2024</b>년 <b>3</b>월 &middot; &euro;10</p>",
      "<pre>line1\n  line2</pre>",
    ].join("");

    const eml = ENC.encode(
      `Subject: HTML Test\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${html}`,
    );
    const adapter = new EmailDocumentAdapter();
    await adapter.load({ bytes: eml, fileName: "html.eml", mimeType: "message/rfc822" }, {});
    const text = (await adapter.getPageText(0)).fullText;

    expect(text).toContain("Docs (https://example.com/docs)");
    expect(text).toContain("Email (mailto:help@example.com)");
    expect(text.match(/https:\/\/example\.com\/same/g)).toHaveLength(1);
    expect(text).toContain("BadJS");
    expect(text).not.toContain("javascript:");
    expect(text).not.toContain("java\tscript:");
    expect(text).not.toContain("data:text/html");
    expect(text).toContain("• one\n• two");
    expect(text).toContain("3. third\n4. fourth");
    expect(text).toContain("H1 | H2\nA1 | B1");
    expect(text).toContain("2024년 3월 · €10");
    expect(text).toContain("line1\n  line2");
    expect((await adapter.search("https://example.com/docs")).matches.length).toBe(1);
    expect((await adapter.search("A1 | B1")).matches.length).toBe(1);
  });

  it("applies identical HTML truncation caps and warnings for both EML and MSG", async () => {
    const oversizedHtml = `<p>${"A".repeat(MAX_EMAIL_BODY_CHARS + 5000)}</p>`;
    const eml = ENC.encode(
      `Subject: Long HTML\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${oversizedHtml}`,
    );
    const msg = buildSyntheticMsg([
      { name: "__substg1.0_0037001F", data: encodeUtf16LeZ("Long HTML") },
      { name: "__substg1.0_1013001F", data: encodeUtf16LeZ(oversizedHtml) },
    ]);

    const emlParsed = parseEmailBytes(eml, "long.eml");
    const msgParsed = parseEmailBytes(msg, "long.msg");
    expect(emlParsed.warnings).toContain(EMAIL_WARNINGS.htmlTruncated);
    expect(msgParsed.warnings).toContain(EMAIL_WARNINGS.htmlTruncated);
    expect(emlParsed.bodyText.length).toBe(MAX_EMAIL_BODY_CHARS);
    expect(msgParsed.bodyText.length).toBe(MAX_EMAIL_BODY_CHARS);

    const inputCapRes = sanitizeEmailHtml("x".repeat(MAX_EMAIL_HTML_INPUT_CHARS + 10));
    expect(inputCapRes.truncated).toBe(true);

    // Page count cap
    const manyLines = Array.from({ length: MAX_EMAIL_PAGES * 45 }, (_, i) => `Line ${i}`).join(
      "\n",
    );
    const pageAdapter = new EmailDocumentAdapter();
    const info = await pageAdapter.load(
      {
        bytes: ENC.encode(`Subject: Many Pages\r\n\r\n${manyLines}`),
        fileName: "pages.eml",
        mimeType: "message/rfc822",
      },
      {},
    );
    expect(info.pageCount).toBe(MAX_EMAIL_PAGES);
    expect(info.warnings).toContain(EMAIL_WARNINGS.pagesTruncated);
    const directPaginated = paginateEmailWithStats({ ...msgParsed, bodyText: manyLines }, 42);
    expect(directPaginated.pages.length).toBe(MAX_EMAIL_PAGES);
    expect(directPaginated.truncated).toBe(true);
  });
});

describe("Phase 103-1 — #1626 linear email header parsing & caps", () => {
  it("parses headers, RFC 2047, and RFC 2231 linearly with step-counter proof", () => {
    const makeHeader = (n: number) =>
      `Subject: Test\r\nX-Fold: ${"a".repeat(20)}\r\n ${"b".repeat(20)}\r\n`.repeat(n);
    const small = parseEmailHeaders(makeHeader(40), {
      maxBlockChars: 100_000,
      maxLineChars: 100_000,
    });
    const large = parseEmailHeaders(makeHeader(160), {
      maxBlockChars: 100_000,
      maxLineChars: 100_000,
    });
    expect(large.steps / Math.max(1, small.steps)).toBeLessThan(5.0);

    // Malformed RFC 2047 and RFC 2231 stay clean and fast
    expect(decodeRfc2047Word(`${"=?utf-8?B?".repeat(500)}tail`)).toContain("tail");
    expect(extractRfc2231Param("attachment; filename*=UTF-8''hello%20world.txt", "filename")).toBe(
      "hello world.txt",
    );
  });

  it("caps single header lines and header blocks on both top-level and MIME part headers", () => {
    const longLineEml = ENC.encode(
      `Subject: ${"S".repeat(MAX_EMAIL_HEADER_LINE_CHARS + 200)}\r\n\r\nBody`,
    );
    const p1 = parseEmailBytes(longLineEml);
    expect(p1.warnings).toContain(EMAIL_WARNINGS.headerTruncated);
    expect(p1.subject.length).toBeLessThanOrEqual(MAX_EMAIL_HEADER_LINE_CHARS);

    const longBlock = `${"X-H: 1234567890\r\n".repeat(Math.ceil(MAX_EMAIL_HEADER_BLOCK_CHARS / 17) + 10)}Subject: Cut\r\n\r\nBody`;
    const p2 = parseEmailBytes(ENC.encode(longBlock));
    expect(p2.warnings).toContain(EMAIL_WARNINGS.headerTruncated);

    const longPartHeader = [
      "Subject: Multipart",
      'Content-Type: multipart/mixed; boundary="P"',
      "",
      "--P",
      "Content-Type: text/plain; charset=utf-8",
      `X-Part-Long: ${"Z".repeat(MAX_EMAIL_HEADER_LINE_CHARS + 100)}`,
      "",
      "Part body",
      "--P--",
    ].join("\r\n");
    const p3 = parseEmailBytes(ENC.encode(longPartHeader));
    expect(p3.warnings).toContain(EMAIL_WARNINGS.headerTruncated);
    expect(p3.bodyText).toBe("Part body");
  });

  it("preserves normal Korean subject and sender including UTF-8 trailing 0xA0 (#526)", () => {
    // '토' in UTF-8 is ED 86 A0 (0xA0 must not be trimmed as whitespace!)
    const raw = ENC.encode(
      "Subject: 토요일 회의 안내\r\nFrom: 홍길동 <hong@example.kr>\r\n\r\n본문",
    );
    const parsed = parseEmailBytes(raw);
    expect(parsed.subject).toBe("토요일 회의 안내");
    expect(parsed.from).toBe("홍길동 <hong@example.kr>");
    expect(parsed.warnings).toBeUndefined();
  });
});
