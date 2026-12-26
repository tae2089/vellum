import { afterEach, describe, expect, it, vi } from "vitest";
import type { LoadedFontAsset } from "../src/fonts/font-loader.js";
import { FontRegistrations } from "../src/fonts/font-registrations.js";

function fixture(
  entry: Partial<LoadedFontAsset["entry"]> = {},
  bytes = new Uint8Array([3, 1, 4]),
): LoadedFontAsset {
  return {
    entry: { id: "sample", file: "sample.ttf", family: "Sample", ...entry },
    bytes,
    mimeType: "font/ttf",
    format: "truetype",
  };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function fontDocument() {
  const installed = new Set<object>();
  const add = vi.fn((face: object) => installed.add(face));
  const remove = vi.fn((face: object) => installed.delete(face));
  const doc = {
    // Same backing store but different wrapper identity on each access (WebKit).
    get fonts() {
      return { add, delete: remove, has: (face: object) => installed.has(face) };
    },
  };
  vi.stubGlobal("document", doc);
  return { installed, add, remove };
}

function setup() {
  const construct = vi.fn();
  const load = vi.fn(async () => {});
  class TestFace {
    constructor(
      readonly family: string,
      readonly buffer: ArrayBuffer,
      readonly descriptors: FontFaceDescriptors,
    ) {
      construct(this);
    }
    async load() {
      await load();
      return this;
    }
  }
  vi.stubGlobal("FontFace", TestFace);
  return { ...fontDocument(), construct, load };
}

afterEach(() => vi.unstubAllGlobals());

describe("per-document font ownership (#1250)", () => {
  it("shares an in-flight load and deletes only the SDK face after the last owner releases", async () => {
    const { installed, load, construct, add, remove } = setup();
    const host = { family: "Sample", weight: "400", style: "normal" };
    installed.add(host);
    const gate = deferred();
    load.mockReturnValueOnce(gate.promise);
    const first = new FontRegistrations();
    const second = new FontRegistrations();
    const duplicate = fixture({ weight: "400", style: "normal", id: "alias", file: "other.ttf" });
    const tasks = [first.add(fixture()), first.add(duplicate), second.add(duplicate)];
    expect(construct).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledOnce();
    expect(add).not.toHaveBeenCalled();
    first.release();
    first.release();
    gate.resolve();
    await Promise.all(tasks);
    await second.add(fixture());
    const face = construct.mock.calls[0][0];
    expect(add).toHaveBeenCalledExactlyOnceWith(face);
    expect(installed).toEqual(new Set([host, face]));
    expect(remove).not.toHaveBeenCalled();
    second.release();
    second.release();
    await first.add(fixture());
    expect(remove).toHaveBeenCalledExactlyOnceWith(face);
    expect(installed).toEqual(new Set([host]));
    expect(construct).toHaveBeenCalledOnce();
  });

  it("keys variants by family, descriptors and the original byte view, not its filename or object identity", async () => {
    const { installed, construct, remove } = setup();
    const first = new FontRegistrations();
    const second = new FontRegistrations();
    const bytes = new Uint8Array([0, 3, 1, 4, 0]).subarray(1, 4);
    const loading = first.add(fixture({}, bytes));
    bytes[2] = 5;
    await loading;
    await second.add(fixture());
    const original = construct.mock.calls[0][0];
    expect(new Uint8Array(original.buffer)).toEqual(new Uint8Array([3, 1, 4]));
    expect(original.descriptors).toEqual({ weight: "400", style: "normal" });
    await second.add(fixture({}, bytes));
    await second.add(fixture({ family: "Another" }));
    await second.add(fixture({ weight: "700" }));
    await second.add(fixture({ style: "italic" }));
    expect(construct).toHaveBeenCalledTimes(5);
    second.release();
    expect(remove).toHaveBeenCalledTimes(4);
    expect(installed).toEqual(new Set([original]));
    first.release();
    expect(installed.size).toBe(0);
  });

  it("pins each pending load and its release to the original Document", async () => {
    const original = setup();
    const gate = deferred();
    original.load.mockReturnValueOnce(gate.promise);
    const first = new FontRegistrations();
    const second = new FontRegistrations();
    const loading = first.add(fixture());
    const other = fontDocument();
    await second.add(fixture());
    expect(original.installed.size).toBe(0);
    expect(other.installed.size).toBe(1);
    gate.resolve();
    await loading;
    expect(original.installed.size).toBe(1);
    first.release();
    expect(original.installed.size).toBe(0);
    expect(other.installed.size).toBe(1);
    second.release();
    expect(other.installed.size).toBe(0);
  });

  it.each(["resolve", "reject"] as const)(
    "ignores late %s after the last release and a new load",
    async (outcome) => {
      const { construct, load, add, installed, remove } = setup();
      const gate = deferred();
      load.mockReturnValueOnce(gate.promise);
      const old = new FontRegistrations();
      const pending = old.add(fixture());
      old.release();
      const current = new FontRegistrations();
      await current.add(fixture());
      if (outcome === "resolve") gate.resolve();
      else gate.reject(new Error("Late failure"));
      await pending;
      await current.add(fixture());
      const face = construct.mock.calls[1][0];
      expect(construct).toHaveBeenCalledTimes(2);
      expect(add).toHaveBeenCalledExactlyOnceWith(face);
      expect(installed).toEqual(new Set([face]));
      expect(remove).not.toHaveBeenCalled();
      current.release();
      expect(remove).toHaveBeenCalledExactlyOnceWith(face);
    },
  );

  it.each(["construct", "load", "add"] as const)(
    "allows another attempt after a failed %s",
    async (stage) => {
      const state = setup();
      state[stage].mockImplementationOnce(() => {
        throw new Error("Unavailable face");
      });
      const owner = new FontRegistrations();
      await owner.add(fixture());
      expect(state.installed.size).toBe(0);
      await owner.add(fixture());
      expect(state.installed.size).toBe(1);
      owner.release();
      expect(state.installed.size).toBe(0);
      expect(state.remove).toHaveBeenCalledOnce();
    },
  );

  it("removes an SDK face if a host wrapper fails after adding it", async () => {
    const { add, installed, remove } = setup();
    const host = { family: "Sample" };
    installed.add(host);
    add.mockImplementationOnce((face) => {
      installed.add(face);
      throw new Error("Host callback failed");
    });
    const owner = new FontRegistrations();
    await owner.add(fixture());
    expect(installed).toEqual(new Set([host]));
    await owner.add(fixture());
    expect(installed.size).toBe(2);
    owner.release();
    expect(remove).toHaveBeenCalledTimes(2);
    expect(installed).toEqual(new Set([host]));
  });

  it("drops all owners of a rejected shared load so a later retry has no stale references", async () => {
    const { load, installed, construct } = setup();
    const gate = deferred();
    load.mockReturnValueOnce(gate.promise);
    const first = new FontRegistrations();
    const second = new FontRegistrations();
    const shared = Promise.all([first.add(fixture()), second.add(fixture())]);
    gate.reject(new Error("Unsupported format"));
    await shared;
    expect(installed.size).toBe(0);
    await second.add(fixture());
    expect(construct).toHaveBeenCalledTimes(2);
    second.release();
    expect(installed.size).toBe(0);
    first.release();
  });

  it("merges completed loads into the live document without removing overlapping faces", async () => {
    const { installed, remove, construct } = setup();
    const target = new FontRegistrations();
    const source = new FontRegistrations();
    await target.add(fixture());
    await source.add(fixture());
    await source.add(fixture({ weight: "700" }));
    target.absorb(source);
    source.release();
    target.absorb(target);
    target.absorb(source);
    await source.add(fixture({ style: "italic" }));
    expect(construct).toHaveBeenCalledTimes(2);
    expect(remove).not.toHaveBeenCalled();
    expect(installed.size).toBe(2);
    target.release();
    expect(installed.size).toBe(0);
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it("releases a source completed after its target closed", async () => {
    const { installed, add, remove } = setup();
    const target = new FontRegistrations();
    const source = new FontRegistrations();
    target.release();
    await source.add(fixture());
    target.absorb(source);
    await source.add(fixture());
    expect(installed.size).toBe(0);
    expect(add).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledOnce();
  });

  it("leaves no face behind when a host closes the document inside fonts.add", async () => {
    const { add, installed, remove } = setup();
    const owner = new FontRegistrations();
    add.mockImplementationOnce((face) => {
      owner.release();
      return installed.add(face);
    });
    await owner.add(fixture());
    expect(installed.size).toBe(0);
    expect(remove).toHaveBeenCalledOnce();
  });

  it("skips unsupported environments without closing the owner", async () => {
    const owner = new FontRegistrations();
    vi.stubGlobal("document", undefined);
    await owner.add(fixture());
    vi.stubGlobal("FontFace", undefined);
    fontDocument();
    await owner.add(fixture());
    const { add } = setup();
    vi.stubGlobal("document", {});
    await owner.add(fixture());
    expect(add).not.toHaveBeenCalled();
    const available = fontDocument();
    await owner.add(fixture());
    expect(available.installed.size).toBe(1);
    owner.release();
  });
});
