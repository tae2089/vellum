import { describe, expect, it } from "vitest";
import { isCfbfMagic, parseCfbf } from "../src/adapters/cfbf-reader.js";
import { paginateEmailLines, parseEmailBytes } from "../src/adapters/email-parser.js";
import { buildSyntheticMsg, encodeUtf16LeZ } from "./helpers/synthetic-msg.js";

describe("Phase 32.4 — Outlook .msg OLE2 CFBF parser", () => {
  it("parses CFBF streams, Korean MAPI properties, Cc/Bcc, FILETIME date, and attachments", () => {
    const props = new Uint8Array(48);
    const pv = new DataView(props.buffer);
    // Tag PR_CLIENT_SUBMIT_TIME (0x00390040) -> 2026-01-15T12:00:00Z
    pv.setUint32(32, (0x0039 << 16) | 0x0040, true);
    const ticks = BigInt(Date.UTC(2026, 0, 15, 12, 0, 0) + 11_644_473_600_000) * 10_000n;
    pv.setUint32(40, Number(ticks & 0xffffffffn), true);
    pv.setUint32(44, Number(ticks >> 32n), true);

    const msg = buildSyntheticMsg([
      { name: "__substg1.0_0037001F", data: encodeUtf16LeZ("Vellum 계약서 검토 요청") },
      { name: "__substg1.0_0C1A001F", data: encodeUtf16LeZ("홍길동") },
      { name: "__substg1.0_0C1F001F", data: encodeUtf16LeZ("hong@example.kr") },
      { name: "__substg1.0_0E04001F", data: encodeUtf16LeZ("kim@example.kr") },
      { name: "__substg1.0_0E03001F", data: encodeUtf16LeZ("park@example.kr") },
      {
        name: "__substg1.0_1000001F",
        data: encodeUtf16LeZ("첨부된 계약서를 확인 부탁드립니다.\n감사합니다."),
      },
      { name: "__properties_version1.0", data: props },
      {
        folder: "__attach_version1.0_#00000000",
        name: "__substg1.0_3707001F",
        data: encodeUtf16LeZ("contract.pdf"),
      },
      {
        folder: "__attach_version1.0_#00000000",
        name: "__substg1.0_370E001F",
        data: encodeUtf16LeZ("application/pdf"),
      },
      {
        folder: "__attach_version1.0_#00000000",
        name: "__substg1.0_37010102",
        data: new Uint8Array(1234),
      },
    ]);

    expect(isCfbfMagic(msg)).toBe(true);
    expect(parseCfbf(msg).entries.length).toBeGreaterThanOrEqual(8);

    const parsed = parseEmailBytes(msg, "notice.msg");
    expect(parsed.format).toBe("msg");
    expect(parsed.subject).toBe("Vellum 계약서 검토 요청");
    expect(parsed.from).toBe("홍길동 <hong@example.kr>");
    expect(parsed.to).toBe("kim@example.kr");
    expect(parsed.cc).toBe("park@example.kr");
    expect(parsed.date).toContain("15 Jan 2026");
    expect(parsed.bodyText).toContain("첨부된 계약서를 확인 부탁드립니다.");
    expect(parsed.attachments).toEqual([
      { filename: "contract.pdf", contentType: "application/pdf", size: 1234 },
    ]);

    const text = paginateEmailLines(parsed, 40).flat().join("\n");
    expect(text).toContain("Cc: park@example.kr");
    expect(text).toContain("contract.pdf (1234 B)");
  });

  it("handles corrupted .msg input gracefully without crashing", () => {
    const parsed = parseEmailBytes(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]), "broken.msg");
    expect(parsed.format).toBe("msg");
    expect(parsed.subject).toBe("broken.msg");
  });
});

describe("MSG attachment name fallback (#2544)", () => {
  const folder = "__attach_version1.0_#00000000";
  const parseNames = (...names: Array<[id: string, value: string]>): string[] => {
    const msg = buildSyntheticMsg([
      ...names.map(([id, value]) => ({
        folder,
        name: `__substg1.0_${id}001F`,
        data: encodeUtf16LeZ(value),
      })),
      { folder, name: "__substg1.0_37010102", data: new Uint8Array(3) },
    ]);
    return parseEmailBytes(msg, "names.msg").attachments.map((a) => a.filename);
  };

  it("keeps the short name when the long name is empty", () => {
    expect(parseNames(["3704", "REVIEW~1.TXT"], ["3707", ""])).toEqual(["REVIEW~1.TXT"]);
    expect(parseNames(["3707", ""], ["3704", "REVIEW~1.TXT"])).toEqual(["REVIEW~1.TXT"]);
  });

  it("prefers a real long name in either property order", () => {
    const short: [string, string] = ["3704", "REVIEW~1.TXT"];
    const long: [string, string] = ["3707", "review notes.txt"];
    expect(parseNames(short, long)).toEqual(["review notes.txt"]);
    expect(parseNames(long, short)).toEqual(["review notes.txt"]);
  });

  it("uses the display name only when both file names are missing", () => {
    expect(parseNames(["3001", "notes.txt"])).toEqual(["notes.txt"]);
    expect(parseNames(["3001", "Display"], ["3704", "REVIEW~1.TXT"])).toEqual(["REVIEW~1.TXT"]);
  });
});

describe("MSG delegated sender (#2531)", () => {
  const parseFrom = (props: Record<string, string>): string =>
    parseEmailBytes(
      buildSyntheticMsg(
        Object.entries(props).map(([id, value]) => ({
          name: `__substg1.0_${id}001F`,
          data: encodeUtf16LeZ(value),
        })),
      ),
      "sender.msg",
    ).from;
  const delegated = { "0C1A": "Assistant", "0042": "Manager", "0065": "manager@example.org" };

  it("does not pair the sender's name with the represented person's address", () => {
    expect(parseFrom(delegated)).toBe("Assistant");
  });

  it("shows the sender's own address when present", () => {
    expect(parseFrom({ ...delegated, "0C1F": "a@example.org" })).toBe("Assistant <a@example.org>");
  });

  it("still uses the represented address when both names are the same person", () => {
    expect(parseFrom({ ...delegated, "0042": "Assistant" })).toBe(
      "Assistant <manager@example.org>",
    );
  });
});
