import type { LoadedFontAsset } from "./font-loader.js";

type Owner = Set<Registration>;
type Registry = Map<string, Set<Registration>>;

// WebKit may return a different JS wrapper for the same document.fonts.
const registries = new WeakMap<Document, Registry>();

interface Registration {
  bytes: Uint8Array<ArrayBuffer>;
  owners: Set<Owner>;
  ready?: Promise<void>;
  installed?: { fonts: FontFaceSet; face: FontFace };
  forget(): void;
}

function sameBytes(left: Uint8Array, right: Uint8Array) {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function findOrCreate(doc: Document, key: string, bytes: Uint8Array): Registration {
  const registry = registries.get(doc) ?? new Map<string, Set<Registration>>();
  registries.set(doc, registry);
  const group = registry.get(key) ?? new Set<Registration>();
  for (const item of group) {
    if (sameBytes(item.bytes, bytes)) return item;
  }
  const item: Registration = {
    // LoadedFontAsset is caller-visible. Keep the exact view passed to the browser.
    bytes: new Uint8Array(bytes),
    owners: new Set(),
    forget() {
      if (group.delete(item) && !group.size) registry.delete(key);
    },
  };
  group.add(item);
  registry.set(key, group);
  return item;
}

function uninstall(item: Registration) {
  if (!item.installed) return;
  const { fonts, face } = item.installed;
  item.installed = undefined;
  try {
    fonts.delete(face);
  } catch {
    // A detached document may no longer provide a usable FontFaceSet.
  }
}

async function install(
  doc: Document,
  item: Registration,
  family: string,
  descriptors: FontFaceDescriptors,
) {
  try {
    const face = new FontFace(family, item.bytes.buffer, descriptors);
    await face.load();
    if (!item.owners.size) return;
    const fonts = doc.fonts;
    try {
      fonts.add(face);
    } catch (error) {
      // A host wrapper can fail after forwarding the add to the native set.
      if (fonts.has?.(face)) fonts.delete(face);
      throw error;
    }
    item.installed = { fonts, face };
    // A host wrapper around add() may have closed the last viewer synchronously.
    if (!item.owners.size) uninstall(item);
  } catch {
    // An unsupported face must not prevent rendering or block a later retry.
    item.forget();
    for (const owner of item.owners) owner.delete(item);
    item.owners.clear();
  }
}

function retain(owner: Owner, item: Registration) {
  owner.add(item);
  item.owners.add(owner);
}

/** @internal One owner's share of the SDK-installed faces in a browser document. */
export class FontRegistrations {
  private readonly owned: Owner = new Set();
  private released = false;

  async add(asset: LoadedFontAsset): Promise<void> {
    if (
      this.released ||
      typeof document === "undefined" ||
      typeof FontFace === "undefined" ||
      !document.fonts
    )
      return;
    const { family, weight = "400", style = "normal" } = asset.entry;
    const key = JSON.stringify([family, weight, style, asset.bytes.byteLength]);
    const item = findOrCreate(document, key, asset.bytes);
    retain(this.owned, item);
    item.ready ??= install(document, item, family, { weight, style });
    await item.ready;
  }

  /** Merge another load into a live document without dropping shared faces in between. */
  absorb(source: FontRegistrations): void {
    if (source === this) return;
    if (!this.released) {
      for (const item of source.owned) retain(this.owned, item);
    }
    source.release();
  }

  release(): void {
    if (this.released) return;
    this.released = true;
    for (const item of this.owned) {
      item.owners.delete(this.owned);
      if (item.owners.size) continue;
      item.forget();
      uninstall(item);
    }
    this.owned.clear();
  }
}
