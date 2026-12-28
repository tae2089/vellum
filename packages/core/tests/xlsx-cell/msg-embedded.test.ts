import { describe, expect, it } from "vitest";
import { type CfbfDirEntry, type CfbfDocument, parseCfbf } from "../../src/adapters/cfbf-reader.js";
import { attachmentBytes } from "../../src/adapters/email-body-parts.js";
import { parseEmailBytes } from "../../src/adapters/email-parser.js";
import { embeddedMsgBytes } from "../../src/adapters/msg-embedded.js";
import { encodeUtf16LeZ } from "../helpers/synthetic-msg.js";

const folder = "__attach_version1.0_#00000000";
const inner = `${folder}/__substg1.0_3701000D`;

/** An outer file holding one attached message: a subject, a long body and a file of its own. */
function outer(): { doc: CfbfDocument; big: Uint8Array } {
  const big = new Uint8Array(9000).map((_, i) => i % 251);
  const streams = new Map<string, Uint8Array>([
    [`${inner}/__substg1.0_0037001F`, encodeUtf16LeZ("전달한 메일")],
    [`${inner}/__substg1.0_1000001F`, encodeUtf16LeZ("안쪽 본문입니다.")],
    [`${inner}/__properties_version1.0`, new Uint8Array(24 + 16).fill(7)],
    [`${inner}/__attach_version1.0_#00000000/__substg1.0_3707001F`, encodeUtf16LeZ("data.bin")],
    [`${inner}/__attach_version1.0_#00000000/__substg1.0_37010102`, big],
    ["__nameid_version1.0/__substg1.0_00020102", new Uint8Array([1, 2, 3])],
  ]);
  const storages = [folder, inner, `${inner}/__attach_version1.0_#00000000`, "__nameid_version1.0"];
  const entry = (path: string, type: number, size = 0): CfbfDirEntry => ({
    index: 0,
    name: path.slice(path.lastIndexOf("/") + 1),
    type,
    leftId: 0,
    rightId: 0,
    childId: 0,
    startSector: 0,
    size,
    path,
  });
  const entries = [
    ...storages.map((path) => entry(path, 1)),
    ...[...streams].map(([path, data]) => entry(path, 2, data.length)),
  ];
  return { doc: { entries, readStream: (e) => streams.get(e.path) as Uint8Array }, big };
}

describe("#3755 a message attached to a message", () => {
  it("is written as a .msg that reads back with its subject, body and file", () => {
    const { doc, big } = outer();
    const bytes = embeddedMsgBytes(doc, folder, []);
    expect(bytes).toBeDefined();
    const file = parseCfbf(bytes as Uint8Array);
    const read = (path: string) => {
      const found = file.entries.find((e) => e.path === path);
      return found ? file.readStream(found) : undefined;
    };
    expect(read("__attach_version1.0_#00000000/__substg1.0_37010102")).toEqual(big);
    expect(read("__nameid_version1.0/__substg1.0_00020102")).toEqual(new Uint8Array([1, 2, 3]));
    // The header of a file's own properties is 8 bytes longer.
    expect(read("__properties_version1.0")).toHaveLength(48);
    const mail = parseEmailBytes(bytes as Uint8Array, "forwarded.msg");
    expect(mail.subject).toBe("전달한 메일");
    expect(mail.bodyText).toContain("안쪽 본문입니다.");
    expect(mail.attachments.map((a) => [a.filename, a.size])).toEqual([["data.bin", big.length]]);
  });

  it("is offered for download from the outer message's list", () => {
    // The outer file is itself written the same way, from a storage that stands for it.
    const under = "outer/__substg1.0_3701000D";
    const { doc } = outer();
    const moved: CfbfDocument = {
      entries: [
        { ...(doc.entries[0] as CfbfDirEntry), name: "__substg1.0_3701000D", path: under },
        ...doc.entries.map((e) => ({ ...e, path: `${under}/${e.path}` })),
      ],
      readStream: (e) => doc.readStream({ ...e, path: e.path.slice(under.length + 1) }),
    };
    moved.entries.push({
      ...(doc.entries[0] as CfbfDirEntry),
      name: "__properties_version1.0",
      type: 2,
      path: `${under}/__properties_version1.0`,
    });
    const read = moved.readStream;
    moved.readStream = (e) =>
      e.path === `${under}/__properties_version1.0` ? new Uint8Array(32) : read(e);
    const file = embeddedMsgBytes(moved, "outer", []) as Uint8Array;
    const mail = parseEmailBytes(file, "outer.msg");
    const attached = mail.attachments.find((a) => a.filename.endsWith(".msg"));
    const bytes = attached && attachmentBytes.get(attached);
    expect(bytes).toBeDefined();
    expect(parseEmailBytes(bytes as Uint8Array, "inner.msg").subject).toBe("전달한 메일");
  });

  it("gives nothing when there is no attached message", () => {
    expect(embeddedMsgBytes({ entries: [], readStream: () => new Uint8Array() }, folder, [])).toBe(
      undefined,
    );
  });
});
