import type { RandomAccessSource } from "../../../random-access-source.js";
import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { matchBalancedTags } from "../../office-xml-balance.js";
import {
  createZipReadBudget,
  listZipEntries,
  readZipEntryBytes,
  ZIP_MAX_ENTRY_BYTES,
  type ZipEntryMeta,
} from "../../office-zip.js";
import { readZipEntryFromSource } from "../../office-zip-stream.js";
import { findEntry } from "../pptx-helpers.js";
import { isPptxNodeHidden } from "../pptx-style-refs.js";
import type { PptxEmbeddedMedia, PptxImage } from "../pptx-types.js";
import { parseOptionalTransform } from "./box-transform.js";

type MediaKind = PptxEmbeddedMedia["kind"];
const mediaTags = ["a:audioFile", "a:wavAudioFile", "a:videoFile", "a:audioCd", "p14:media"];
const clipMime = new Map<string, string>([
  ["wav", "audio/wav"],
  ["mp3", "audio/mpeg"],
  ["m4a", "audio/mp4"],
  ["oga", "audio/ogg"],
  ["mp4", "video/mp4"],
  ["m4v", "video/mp4"],
  ["webm", "video/webm"],
  ["ogv", "video/ogg"],
  ["ogg", "audio/ogg"],
]);
const MAX_CLIPS_PER_SLIDE = 64;

function localPart(path: string): boolean {
  return (
    !/[:\\?#]/.test(path) && path.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

function resolveClipMime(path: string, expected?: MediaKind): string | undefined {
  const ext = path.split(".").at(-1)?.toLowerCase() ?? "";
  const mime = clipMime.get(ext);
  if (!mime || !expected || mime.startsWith(`${expected}/`)) return mime;
  if (ext === "mp4" && expected === "audio") return "audio/mp4";
  if (ext === "webm" && expected === "audio") return "audio/webm";
  if (ext === "ogg" && expected === "video") return "video/ogg";
}

function internalMediaRels(xml: string, paths: ReadonlyMap<string, string>) {
  const result = new Map<string, string>();
  for (const { header } of matchTagBlocks(xml, "Relationship")) {
    const mode = getXmlAttr(header, "TargetMode")?.toLowerCase();
    const type = getXmlAttr(header, "Type");
    const id = getXmlAttr(header, "Id");
    if (!id || (mode && mode !== "internal") || !type || !/\/(?:audio|video|media)$/.test(type))
      continue;
    const target = paths.get(id);
    if (target && localPart(target)) result.set(id, target);
  }
  return result;
}

function expectedKind(tags: { tag: string }[]): MediaKind | undefined {
  if (tags.some(({ tag }) => tag === "a:videoFile")) return "video";
  if (tags.some(({ tag }) => tag === "a:audioFile" || tag === "a:wavAudioFile")) return "audio";
}

function resolveClip(
  tags: ReturnType<typeof matchBalancedTags>,
  rels: ReadonlyMap<string, string>,
  entries: ZipEntryMeta[],
) {
  const hint = expectedKind(tags);
  // Modern Office may retain an old link and also provide a usable embedded copy.
  const modern = tags.filter(({ tag }) => tag === "p14:media");
  const candidateTags = [...modern, ...tags.filter(({ tag }) => tag !== "p14:media")];
  for (const node of candidateTags) {
    const id = getXmlAttr(node.attrs, "r:embed") ?? getXmlAttr(node.attrs, "r:link");
    const path = id ? rels.get(id) : undefined;
    if (!path) continue;
    const mimeType = resolveClipMime(path, hint);
    if (!mimeType) continue;
    const entry = findEntry(entries, path);
    if (!entry || entry.uncompressedSize === 0 || entry.uncompressedSize > ZIP_MAX_ENTRY_BYTES)
      continue;
    const kind: MediaKind = mimeType.startsWith("audio/") ? "audio" : "video";
    return { archivePath: entry.name, mimeType, kind };
  }
}

function clipRect(body: string, paths: ReadonlyMap<string, string>, images: readonly PptxImage[]) {
  const blip = matchTagBlocks(body, "a:blip")[0];
  const id = blip ? getXmlAttr(blip.header, "r:embed") : null;
  const poster = id ? paths.get(id) : undefined;
  const matched = poster ? images.filter(({ mediaPath }) => poster === mediaPath) : [];
  const bounds = matched.length === 1 ? matched[0] : parseOptionalTransform(body);
  return bounds
    ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
    : undefined;
}

export function collectPptxEmbeddedMedia(
  xml: string,
  relsXml: string,
  paths: ReadonlyMap<string, string>,
  entries: ZipEntryMeta[],
  images: readonly PptxImage[],
): { clips: PptxEmbeddedMedia[]; unsupported: boolean } {
  const rels = internalMediaRels(relsXml, paths);
  const clips: PptxEmbeddedMedia[] = [];
  const ids = new Set<string>();
  let unsupported = false;
  for (const { body } of matchBalancedTags(xml, ["p:pic"])) {
    if (isPptxNodeHidden(body)) continue;
    const tags = matchBalancedTags(body, mediaTags);
    if (!tags.length) continue;
    const resolved =
      clips.length < MAX_CLIPS_PER_SLIDE ? resolveClip(tags, rels, entries) : undefined;
    if (!resolved) {
      unsupported = true;
      continue;
    }
    const props = matchTagBlocks(body, "p:cNvPr")[0]?.header ?? "";
    const key = getXmlAttr(props, "id");
    const id = key && /^\d+$/.test(key) && !ids.has(key) ? key : `media-${clips.length + 1}`;
    ids.add(id);
    const title = (getXmlAttr(props, "name") || resolved.archivePath.split("/").at(-1) || id).slice(
      0,
      160,
    );
    const rect = clipRect(body, paths, images);
    clips.push({ ...resolved, id, title, ...(rect ? { rect } : {}) });
  }
  return { clips, unsupported };
}

function startsWith(bytes: Uint8Array, value: string, offset = 0): boolean {
  return [...value].every((char, i) => bytes[offset + i] === char.charCodeAt(0));
}

function validSignature(bytes: Uint8Array, mime: string): boolean {
  switch (mime) {
    case "audio/wav":
      return (
        bytes.length >= 44 &&
        startsWith(bytes, "RIFF") &&
        startsWith(bytes, "WAVE", 8) &&
        new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true) + 8 <=
          bytes.length
      );
    case "audio/mpeg":
      return startsWith(bytes, "ID3") || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0);
    case "audio/mp4":
    case "video/mp4":
      return startsWith(bytes, "ftyp", 4);
    case "audio/webm":
    case "video/webm":
      return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
    case "audio/ogg":
    case "video/ogg":
      return startsWith(bytes, "OggS");
    default:
      return false;
  }
}

/** Load just the requested ZIP part from a `RandomAccessSource` on demand (never autoplay). */
export async function readPptxEmbeddedMediaFromSource(
  source: RandomAccessSource,
  entriesByLower: ReadonlyMap<string, ZipEntryMeta>,
  media: PptxEmbeddedMedia,
): Promise<Uint8Array | null> {
  if (
    !localPart(media.archivePath) ||
    resolveClipMime(media.archivePath, media.kind) !== media.mimeType
  )
    return null;
  try {
    const entry = entriesByLower.get(media.archivePath.toLowerCase());
    if (!entry?.uncompressedSize || entry.uncompressedSize > ZIP_MAX_ENTRY_BYTES) return null;
    const data = await readZipEntryFromSource(source, entry, {
      maxBytes: ZIP_MAX_ENTRY_BYTES,
      budget: createZipReadBudget(ZIP_MAX_ENTRY_BYTES),
    });
    return data.byteLength === entry.uncompressedSize && validSignature(data, media.mimeType)
      ? data
      : null;
  } catch {
    return null;
  }
}

/** Load just the requested ZIP part. The caller controls when to invoke this (never autoplay). */
export async function readPptxEmbeddedMedia(
  bytes: Uint8Array,
  media: PptxEmbeddedMedia,
): Promise<Uint8Array | null> {
  if (
    !localPart(media.archivePath) ||
    resolveClipMime(media.archivePath, media.kind) !== media.mimeType
  )
    return null;
  try {
    const entry = findEntry(listZipEntries(bytes), media.archivePath);
    if (!entry?.uncompressedSize || entry.uncompressedSize > ZIP_MAX_ENTRY_BYTES) return null;
    const data = await readZipEntryBytes(bytes, entry, {
      budget: createZipReadBudget(ZIP_MAX_ENTRY_BYTES),
    });
    return data.byteLength === entry.uncompressedSize && validSignature(data, media.mimeType)
      ? data
      : null;
  } catch {
    return null;
  }
}
