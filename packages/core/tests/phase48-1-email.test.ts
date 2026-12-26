import { describe, expect, it } from "vitest";
import { stripHtmlToText } from "../src/adapters/email-html.js";
import { parseEmailBytes } from "../src/adapters/email-parser.js";
import { extractMentions } from "../src/collaboration-presence.js";
import { createMediaAnnotation } from "../src/media-annotations.js";

interface MiniCfbfEntry {
  name: string;
  type: number;
  childId: number;
  leftId: number;
  rightId: number;
  startSect: number;
  size: number;
  data?: Uint8Array;
}

const CFBF_SECTOR = 512;

function linkEntryChain(dirEntries: MiniCfbfEntry[], parentIdx: number, children: number[]): void {
  const first = children[0];
  const parent = dirEntries[parentIdx];
  if (first === undefined || !parent) return;
  parent.childId = first;
  for (let i = 0; i < children.length - 1; i++) {
    const curIdx = children[i];
    const nextIdx = children[i + 1];
    const cur = curIdx !== undefined ? dirEntries[curIdx] : undefined;
    if (cur && nextIdx !== undefined) cur.rightId = nextIdx;
  }
}

function writeCfbfDirEntries(
  file: Uint8Array,
  dirEntries: MiniCfbfEntry[],
  dirStart: number,
): void {
  const dv = new DataView(file.buffer);
  dirEntries.forEach((e, idx) => {
    const off = (dirStart + 1) * CFBF_SECTOR + idx * 128;
    const nameBytes = new Uint8Array(64);
    const ndv = new DataView(nameBytes.buffer);
    for (let i = 0; i < e.name.length; i++) ndv.setUint16(i * 2, e.name.charCodeAt(i), true);
    file.set(nameBytes, off);
    dv.setUint16(off + 64, (e.name.length + 1) * 2, true);
    file[off + 66] = e.type;
    file[off + 67] = 1;
    dv.setInt32(off + 68, e.leftId, true);
    dv.setInt32(off + 72, e.rightId, true);
    dv.setInt32(off + 76, e.childId, true);
    dv.setInt32(off + 116, e.startSect, true);
    dv.setUint32(off + 120, e.size, true);
  });
}

function writeCfbfFat(
  file: Uint8Array,
  dirEntries: MiniCfbfEntry[],
  dirStart: number,
  dirSectors: number,
  fatStart: number,
): void {
  const dv = new DataView(file.buffer);
  const fatOff = (fatStart + 1) * CFBF_SECTOR;
  for (let i = 0; i < fatStart + 1; i++) dv.setInt32(fatOff + i * 4, -2, true);
  let cur = 0;
  for (const e of dirEntries) {
    if (e.type !== 2 || !e.data || e.data.byteLength === 0) continue;
    const count = Math.max(1, Math.ceil(e.data.byteLength / CFBF_SECTOR));
    for (let i = 0; i < count - 1; i++) dv.setInt32(fatOff + (cur + i) * 4, cur + i + 1, true);
    dv.setInt32(fatOff + (cur + count - 1) * 4, -2, true);
    cur += count;
  }
  for (let i = 0; i < dirSectors - 1; i++) {
    dv.setInt32(fatOff + (dirStart + i) * 4, dirStart + i + 1, true);
  }
  dv.setInt32(fatOff + (dirStart + dirSectors - 1) * 4, -2, true);
  dv.setInt32(fatOff + fatStart * 4, -3, true);
}

function allocateCfbfSectors(dirEntries: MiniCfbfEntry[]): Uint8Array[] {
  const dataSectors: Uint8Array[] = [];
  let nextSect = 0;
  for (const e of dirEntries) {
    if (e.type !== 2) continue;
    if (!e.data || e.data.byteLength === 0) {
      e.startSect = -2;
      continue;
    }
    const count = Math.max(1, Math.ceil(e.data.byteLength / CFBF_SECTOR));
    e.startSect = nextSect;
    for (let i = 0; i < count; i++) {
      const sec = new Uint8Array(CFBF_SECTOR);
      sec.set(e.data.subarray(i * CFBF_SECTOR, (i + 1) * CFBF_SECTOR));
      dataSectors.push(sec);
    }
    nextSect += count;
  }
  return dataSectors;
}

function buildMiniCfbf(
  streams: Array<{ name: string; data: Uint8Array }>,
  storages: string[],
): Uint8Array {
  const dirEntries: MiniCfbfEntry[] = [
    { name: "Root Entry", type: 5, childId: 1, leftId: -1, rightId: -1, startSect: -2, size: 0 },
  ];
  const rootChildren: number[] = [];
  const attachChildren: number[] = [];
  const embeddedChildren: number[] = [];

  for (const s of storages) {
    const idx = dirEntries.length;
    dirEntries.push({
      name: s.split("/").pop() ?? s,
      type: 1,
      childId: -1,
      leftId: -1,
      rightId: -1,
      startSect: -2,
      size: 0,
    });
    (s.includes("/") ? attachChildren : rootChildren).push(idx);
  }
  for (const st of streams) {
    const parts = st.name.split("/");
    const idx = dirEntries.length;
    dirEntries.push({
      name: parts[parts.length - 1] ?? st.name,
      type: 2,
      childId: -1,
      leftId: -1,
      rightId: -1,
      startSect: 0,
      size: st.data.byteLength,
      data: st.data,
    });
    const target =
      parts.length === 1 ? rootChildren : parts.length === 2 ? attachChildren : embeddedChildren;
    target.push(idx);
  }

  linkEntryChain(dirEntries, 0, rootChildren);
  const attachIdx = dirEntries.findIndex((e) => e.name.startsWith("__attach_"));
  if (attachIdx >= 0) linkEntryChain(dirEntries, attachIdx, attachChildren);
  const embIdx = dirEntries.findIndex((e) => e.name.toLowerCase() === "__substg1.0_3701000d");
  if (embIdx >= 0) linkEntryChain(dirEntries, embIdx, embeddedChildren);

  const dataSectors = allocateCfbfSectors(dirEntries);
  const dirStart = dataSectors.length;
  const dirSectors = Math.ceil((dirEntries.length * 128) / CFBF_SECTOR);
  const fatStart = dirStart + dirSectors;
  const file = new Uint8Array((fatStart + 2) * CFBF_SECTOR);
  const dv = new DataView(file.buffer);
  file.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  dv.setUint16(24, 0x003e, true);
  dv.setUint16(26, 3, true);
  dv.setUint16(28, 0xfffe, true);
  dv.setUint16(30, 9, true);
  dv.setUint16(32, 6, true);
  dv.setUint32(44, 1, true);
  dv.setUint32(48, dirStart, true);
  dv.setUint32(56, 0, true);
  dv.setUint32(60, -2, true);
  dv.setUint32(68, -2, true);
  dv.setUint32(76, fatStart, true);
  for (let i = 1; i < 109; i++) dv.setInt32(76 + i * 4, -1, true);
  dataSectors.forEach((sec, idx) => {
    file.set(sec, (idx + 1) * CFBF_SECTOR);
  });
  writeCfbfDirEntries(file, dirEntries, dirStart);
  writeCfbfFat(file, dirEntries, dirStart, dirSectors, fatStart);
  return file;
}

function utf16le(str: string): Uint8Array {
  const buf = new Uint8Array(str.length * 2);
  const dv = new DataView(buf.buffer);
  for (let i = 0; i < str.length; i++) dv.setUint16(i * 2, str.charCodeAt(i), true);
  return buf;
}

describe("Phase 48-1: Email parser & mention fixes", () => {
  it("#1485 preserves spaces in unquoted filename and lists named inline text parts as attachments", () => {
    const eml = [
      "Subject: Attach Test",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="B1"',
      "",
      "--B1",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Disposition: inline; filename=my report.pdf",
      "",
      "inline body text",
      "--B1--",
      "",
    ].join("\r\n");
    const parsed = parseEmailBytes(new TextEncoder().encode(eml));
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0]?.filename).toBe("my report.pdf");
    expect(parsed.bodyText).toContain("inline body text");
  });

  it("#1483 uses SMTP sender over Exchange DN and lists embedded MSG attachments with subject", () => {
    const msg = buildMiniCfbf(
      [
        { name: "__substg1.0_0037001F", data: utf16le("Outer Mail") },
        { name: "__substg1.0_0C1A001F", data: utf16le("Kim") },
        { name: "__substg1.0_0C1E001F", data: utf16le("EX") },
        { name: "__substg1.0_0065001F", data: utf16le("/O=EXCHANGELABS/OU=TEST/CN=KIM") },
        { name: "__substg1.0_5D01001F", data: utf16le("kim@company.com") },
        {
          name: "__attach_version1.0_#00000000/__substg1.0_3701000D/__substg1.0_0037001F",
          data: utf16le("Nested Report"),
        },
      ],
      ["__attach_version1.0_#00000000", "__attach_version1.0_#00000000/__substg1.0_3701000D"],
    );
    const parsed = parseEmailBytes(msg, "test.msg");
    expect(parsed.from).toBe("Kim <kim@company.com>");
    expect(parsed.from).not.toContain("/O=EXCHANGELABS");
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0]?.filename).toBe("Nested Report.msg");
    expect(parsed.attachments[0]?.contentType).toBe("message/rfc822");

    // Without SMTP property, shows only sender name (no Exchange DN).
    const msgNoSmtp = buildMiniCfbf(
      [
        { name: "__substg1.0_0037001F", data: utf16le("DN Only") },
        { name: "__substg1.0_0C1A001F", data: utf16le("Lee") },
        { name: "__substg1.0_0C1E001F", data: utf16le("EX") },
        { name: "__substg1.0_0065001F", data: utf16le("/O=EXCHANGELABS/OU=TEST/CN=LEE") },
      ],
      [],
    );
    expect(parseEmailBytes(msgNoSmtp, "dn.msg").from).toBe("Lee");
  });

  it("#1480 decodes raw EUC-KR Subject bytes using Content-Type charset", () => {
    // "한글" in EUC-KR: C7 D1 B1 DB
    const eucKrSubject = new Uint8Array([0xc7, 0xd1, 0xb1, 0xdb]);
    const prefix = new TextEncoder().encode("Subject: ");
    const suffix = new TextEncoder().encode(
      "\r\nContent-Type: text/plain; charset=euc-kr\r\n\r\nhello",
    );
    const raw = new Uint8Array(prefix.length + eucKrSubject.length + suffix.length);
    raw.set(prefix, 0);
    raw.set(eucKrSubject, prefix.length);
    raw.set(suffix, prefix.length + eucKrSubject.length);
    expect(parseEmailBytes(raw).subject).toBe("한글");
  });

  it("#1477 strips inline HTML tags without adding spaces and preserves <pre> newlines", () => {
    expect(stripHtmlToText("<b>2024</b>년 <b>3</b>월 <b>홍길동</b>님께")).toBe(
      "2024년 3월 홍길동님께",
    );
    expect(stripHtmlToText("<pre>line1\n  line2\nline3</pre>")).toBe("line1\n  line2\nline3");
  });

  it("#1224 skips email addresses, strips trailing periods, keeps internal dots and Korean handles", () => {
    const note = createMediaAnnotation({
      id: "1",
      startSec: 1,
      author: "Kim",
      content: "Send to team@example.org and ping @min. Also @kim.min and @김민수. Repeat @min.",
    });
    expect(note.mentions).toEqual(["min", "kim.min", "김민수"]);
    expect(extractMentions("contact a.b+1@corp.co.kr @박지훈.")).toEqual(["박지훈"]);
  });

  it("#1223 splits only on actual MIME boundary lines and handles headerless parts", () => {
    const cases: Array<[string, string]> = [
      ["Content-Type: text/plain\r\n\r\nA--PartB", "A--PartB"],
      ["\r\nSECOND", "SECOND"],
      ["Content-Type: text/plain\r\n\r\nSECOND", "SECOND"],
    ];
    for (const [part, expected] of cases) {
      const eml = [
        "Subject: Test",
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="Part"',
        "",
        "--Part",
        part,
        "--Part--",
        "",
      ].join("\r\n");
      expect(parseEmailBytes(new TextEncoder().encode(eml)).bodyText).toBe(expected);
    }
  });
});
