import type {
  CfbfDirEntry,
  CfbfDocument,
} from "../../../packages/core/src/adapters/cfbf-reader.js";
import { embeddedMsgBytes } from "../../../packages/core/src/adapters/msg-embedded.js";

const utf16 = (text: string) => {
  const out = new Uint8Array((text.length + 1) * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < text.length; i++) view.setUint16(i * 2, text.charCodeAt(i), true);
  return out;
};

/** An `.msg` with another message attached, written from a description of its storages. */
export function msgWithAttachedMessage(): Buffer {
  const top = "outer/__substg1.0_3701000D";
  const attach = `${top}/__attach_version1.0_#00000000`;
  const inner = `${attach}/__substg1.0_3701000D`;
  const streams = new Map<string, Uint8Array>([
    [`${top}/__substg1.0_0037001F`, utf16("회의록을 전달합니다")],
    [`${top}/__substg1.0_1000001F`, utf16("첨부한 메일을 확인해 주세요.")],
    [`${top}/__properties_version1.0`, new Uint8Array(32)],
    [`${inner}/__substg1.0_0037001F`, utf16("지난 회의록")],
    [`${inner}/__substg1.0_1000001F`, utf16("지난 회의에서 정한 일입니다.")],
    [`${inner}/__properties_version1.0`, new Uint8Array(24)],
  ]);
  const storages = [top, attach, inner];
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
  const doc: CfbfDocument = {
    entries: [
      ...storages.map((path) => entry(path, 1)),
      ...[...streams].map(([path, data]) => entry(path, 2, data.length)),
    ],
    readStream: (e) => streams.get(e.path) as Uint8Array,
  };
  return Buffer.from(embeddedMsgBytes(doc, "outer", []) as Uint8Array);
}
