import type { CfbfDirEntry, CfbfDocument } from "./cfbf-reader.js";

/**
 * A message attached to a message is a storage inside the outer file. This writes that storage
 * out as a `.msg` file of its own, so that it can be downloaded (#3755).
 */

const SECTOR = 512;
const MINI = 64;
/** Streams below this size live in the mini stream. */
const MINI_CUTOFF = 4096;
const FREE = 0xffffffff;
const END = 0xfffffffe;
const FAT = 0xfffffffd;
/** FAT sectors the header itself can name; a larger file would need DIFAT sectors. */
const HEADER_FAT_SECTORS = 109;
const NAMED_PROPERTIES = "__nameid_version1.0";
const PROPERTIES = "__properties_version1.0";

interface Node {
  name: string;
  data?: Uint8Array;
  children: Node[];
}

/** The storage at `path` and everything under it, as a tree. */
function subtree(doc: CfbfDocument, path: string, name: string): Node {
  const prefix = `${path.toLowerCase()}/`;
  const root: Node = { name, children: [] };
  const found = new Map<string, Node>([["", root]]);
  const under = doc.entries
    .filter((entry) => entry.type !== 0 && entry.path.toLowerCase().startsWith(prefix))
    .sort((a, b) => a.path.split("/").length - b.path.split("/").length);
  for (const entry of under) {
    const relative = entry.path.slice(prefix.length);
    const parent = found.get(relative.slice(0, -entry.name.length - 1).toLowerCase()) ?? root;
    const node: Node = {
      name: entry.name,
      children: [],
      ...(entry.type === 2 ? { data: doc.readStream(entry) } : {}),
    };
    parent.children.push(node);
    found.set(relative.toLowerCase(), node);
  }
  return root;
}

/** An attached message's property header lacks the last 8 reserved bytes of a file's own. */
function topLevelProperties(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length + 8);
  out.set(data.subarray(0, 24));
  out.set(data.subarray(24), 32);
  return out;
}

const upper = (name: string) => name.toUpperCase();
/** The order of siblings: shorter names first, then by their upper case. */
const compare = (a: Node, b: Node) =>
  a.name.length - b.name.length || (upper(a.name) < upper(b.name) ? -1 : 1);

interface Entry {
  node: Node;
  left: number;
  right: number;
  child: number;
  start: number;
}

/** The directory: every node, its siblings as a balanced tree. */
function directory(root: Node): Entry[] {
  const entries: Entry[] = [{ node: root, left: FREE, right: FREE, child: FREE, start: END }];
  const balanced = (ids: number[]): number => {
    const middle = ids.length >> 1;
    const id = ids[middle];
    if (id === undefined) return FREE;
    const entry = entries[id] as Entry;
    entry.left = balanced(ids.slice(0, middle));
    entry.right = balanced(ids.slice(middle + 1));
    return id;
  };
  for (let i = 0; i < entries.length; i++) {
    const parent = entries[i] as Entry;
    const ids = [...parent.node.children].sort(compare).map((node) => {
      entries.push({ node, left: FREE, right: FREE, child: FREE, start: END });
      return entries.length - 1;
    });
    parent.child = balanced(ids);
  }
  return entries;
}

/** Cuts `data` into the sectors of `size`, chained in `table`; returns the first one. */
function place(data: Uint8Array, size: number, table: number[], out: Uint8Array[]): number {
  if (!data.length) return END;
  const first = table.length;
  for (let at = 0; at < data.length; at += size) {
    const sector = new Uint8Array(size);
    sector.set(data.subarray(at, at + size));
    out.push(sector);
    table.push(at + size < data.length ? table.length + 1 : END);
  }
  return first;
}

function join(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const words = (values: readonly number[]): Uint8Array => {
  const out = new Uint8Array(Math.ceil(values.length / (SECTOR / 4)) * SECTOR).fill(0xff);
  const view = new DataView(out.buffer);
  values.forEach((value, i) => {
    view.setUint32(i * 4, value, true);
  });
  return out;
};

function directoryBytes(entries: readonly Entry[]): Uint8Array {
  const out = new Uint8Array(Math.ceil((entries.length * 128) / SECTOR) * SECTOR);
  const view = new DataView(out.buffer);
  for (let i = 0; i < out.length / 128; i++)
    for (const at of [68, 72, 76]) view.setUint32(i * 128 + at, FREE, true);
  entries.forEach((entry, i) => {
    const base = i * 128;
    const name = entry.node.name.slice(0, 31);
    for (let c = 0; c < name.length; c++) view.setUint16(base + c * 2, name.charCodeAt(c), true);
    view.setUint16(base + 64, (name.length + 1) * 2, true);
    out[base + 66] = i === 0 ? 5 : entry.node.data ? 2 : 1;
    out[base + 67] = 1;
    view.setUint32(base + 68, entry.left, true);
    view.setUint32(base + 72, entry.right, true);
    view.setUint32(base + 76, entry.child, true);
    view.setUint32(base + 116, entry.start, true);
    view.setUint32(base + 120, entry.node.data?.length ?? 0, true);
  });
  return out;
}

/** A version 3 compound file of the tree, or undefined when it is too large for one. */
function write(root: Node): Uint8Array | undefined {
  const entries = directory(root);
  const fat: number[] = [];
  const miniFat: number[] = [];
  const sectors: Uint8Array[] = [];
  const miniSectors: Uint8Array[] = [];
  for (const entry of entries.slice(1)) {
    const data = entry.node.data;
    if (!data) continue;
    entry.start =
      data.length < MINI_CUTOFF
        ? place(data, MINI, miniFat, miniSectors)
        : place(data, SECTOR, fat, sectors);
    if (!data.length) entry.start = END;
  }
  const miniStream = join(miniSectors);
  root.data = miniStream;
  (entries[0] as Entry).start = place(miniStream, SECTOR, fat, sectors);
  const miniFatStart = miniFat.length ? place(words(miniFat), SECTOR, fat, sectors) : END;
  const directoryStart = place(directoryBytes(entries), SECTOR, fat, sectors);
  let count = 1;
  while (count * (SECTOR / 4) < fat.length + count) count++;
  if (count > HEADER_FAT_SECTORS) return undefined;
  const fatStart = fat.length;
  for (let i = 0; i < count; i++) fat.push(FAT);
  const header = new Uint8Array(SECTOR);
  const view = new DataView(header.buffer);
  header.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  view.setUint16(24, 0x3e, true);
  view.setUint16(26, 3, true);
  view.setUint16(28, 0xfffe, true);
  view.setUint16(30, 9, true);
  view.setUint16(32, 6, true);
  view.setUint32(44, count, true);
  view.setUint32(48, directoryStart, true);
  view.setUint32(56, MINI_CUTOFF, true);
  view.setUint32(60, miniFatStart, true);
  view.setUint32(64, Math.ceil(miniFat.length / (SECTOR / 4)), true);
  view.setUint32(68, END, true);
  for (let i = 0; i < HEADER_FAT_SECTORS; i++)
    view.setUint32(76 + i * 4, i < count ? fatStart + i : FREE, true);
  return join([header, ...sectors, words(fat)]);
}

/** The `.msg` of the message attached in `folder`, or undefined when there is none to write. */
export function embeddedMsgBytes(
  doc: CfbfDocument,
  folder: string,
  entries: readonly CfbfDirEntry[],
): Uint8Array | undefined {
  const storage = entries.find(
    (entry) => entry.type === 1 && entry.name.toLowerCase() === "__substg1.0_3701000d",
  );
  const path = storage?.path ?? `${folder}/__substg1.0_3701000D`;
  const root = subtree(doc, path, "Root Entry");
  const properties = root.children.find((node) => node.name.toLowerCase() === PROPERTIES);
  if (!properties?.data) return undefined;
  properties.data = topLevelProperties(properties.data);
  // Named properties are kept once, by the outer file.
  if (!root.children.some((node) => node.name.toLowerCase() === NAMED_PROPERTIES)) {
    const shared = doc.entries.find((entry) => entry.path.toLowerCase() === NAMED_PROPERTIES);
    if (shared) root.children.push(subtree(doc, shared.path, shared.name));
  }
  return write(root);
}
