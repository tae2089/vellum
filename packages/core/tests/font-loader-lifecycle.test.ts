import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { documentWarnings } from "../src/document-warnings.js";
import { WebFontLoader } from "../src/fonts/font-loader.js";
import { FontScope } from "../src/fonts/font-scope.js";

function manifest(name = "Sample") {
  return Response.json({ fontList: [{ id: "sample", family: name, file: "sample.ttf" }] });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function observeBrowser() {
  const add = vi.fn();
  const remove = vi.fn();
  vi.stubGlobal("document", { fonts: { add, delete: remove } });
  vi.stubGlobal(
    "FontFace",
    class {
      async load() {
        return this;
      }
    },
  );
  return { add, remove };
}

afterEach(() => vi.unstubAllGlobals());

describe("WebFontLoader cleanup (#1250)", () => {
  it.each([200, 404, 410])(
    "keeps old manifest completions (%i) out of a fresh cache",
    async (status) => {
      const old = deferred<Response>();
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockReturnValueOnce(old.promise)
        .mockResolvedValueOnce(manifest("Current"));
      const loader = new WebFontLoader({ fetchImpl });
      const pending = loader.loadManifest("/fonts");
      loader.reset();
      const current = await loader.loadManifest("/fonts");
      old.resolve(status === 200 ? manifest("Old") : new Response(null, { status }));
      expect(await pending).toBeNull();
      expect(current?.fontList[0].family).toBe("Current");
      expect(await loader.loadManifest("/fonts/")).toBe(current);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    },
  );

  it("discards a response body that finishes after reset and restores the full byte allowance", async () => {
    const { add, remove } = observeBrowser();
    const reading = deferred<void>();
    const body = deferred<ArrayBuffer>();
    const response = new Response();
    response.arrayBuffer = () => {
      reading.resolve();
      return body.promise;
    };
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(manifest())
      .mockResolvedValueOnce(response)
      .mockResolvedValueOnce(manifest())
      .mockResolvedValueOnce(new Response(new Uint8Array([9, 8])))
      .mockResolvedValueOnce(manifest())
      .mockResolvedValueOnce(new Response(new Uint8Array([7, 6])));
    const loader = new WebFontLoader({ fetchImpl, maxTotalCacheBytes: 2 });
    const load = () => loader.loadFontsForDocument(["Sample"], "/fonts");
    const pending = load();
    await reading.promise;
    loader.reset();
    loader.reset();
    const first = await load();
    body.resolve(new Uint8Array([1, 2]).buffer);
    expect(await pending).toEqual({ familyMap: new Map(), loadedAssets: [] });
    expect((await load()).loadedAssets[0].bytes).toEqual(new Uint8Array([9, 8]));
    expect(add).toHaveBeenCalledTimes(1);
    loader.reset();
    expect(remove).toHaveBeenCalledTimes(1);
    const next = await load();
    expect(next.loadedAssets[0].bytes).toEqual(new Uint8Array([7, 6]));
    first.release?.();
    expect(remove).toHaveBeenCalledTimes(1);
    next.release?.();
    next.release?.();
    expect(remove).toHaveBeenCalledTimes(2);
    expect(fetchImpl).toHaveBeenCalledTimes(6);
  });

  it("retains an adapter's committed faces across loader resets and drops a cancelled scope", async () => {
    const { add, remove } = observeBrowser();
    const gate = deferred<Response>();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(manifest())
      .mockResolvedValueOnce(new Response(new Uint8Array([1])))
      .mockReturnValueOnce(gate.promise);
    const loader = new WebFontLoader({ fetchImpl });
    const viewer = new FontScope();
    const load = (scope?: FontScope) =>
      loader.loadFontsForDocument(["Sample"], "/fonts", undefined, scope);
    await load(viewer);
    await load(viewer);
    const direct = await load();
    expect(add).toHaveBeenCalledTimes(1);
    loader.reset();
    direct.release?.();
    expect(remove).not.toHaveBeenCalled();
    const other = new FontScope();
    const abandoned = load(other);
    other.release();
    gate.resolve(manifest());
    expect((await abandoned).loadedAssets).toHaveLength(0);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    viewer.release();
    viewer.release();
    expect(remove).toHaveBeenCalledExactlyOnceWith(add.mock.calls[0][0]);
    expect((await load(viewer)).loadedAssets).toHaveLength(0);
    expect(add).toHaveBeenCalledTimes(1);
  });

  it.each(["manifest", "registration"])(
    "keeps a verified viewer on generic fallback if reset interrupts %s",
    async (stage) => {
      const { add, remove } = observeBrowser();
      const gate = deferred<void>();
      const reached = deferred<void>();
      const hold = async () => {
        reached.resolve();
        await gate.promise;
      };
      vi.stubGlobal(
        "FontFace",
        class {
          async load() {
            if (stage === "registration") await hold();
            return this;
          }
        },
      );
      const data = new Uint8Array([7, 5, 1]);
      const loader = new WebFontLoader({
        fetchImpl: async (input) => {
          if (String(input).endsWith("fonts.json")) {
            if (stage === "manifest") await hold();
            return manifest();
          }
          return new Response(data);
        },
      });
      const scope = new FontScope();
      const policy = { sample: createHash("sha256").update(data).digest("hex") };
      const pending = loader.loadFontsForDocument(["Sample"], "/fonts", policy, scope);
      await reached.promise;
      loader.reset();
      gate.resolve();
      const result = await pending;
      expect(result.loadedAssets).toEqual([]);
      expect(result.familyMap.get("Sample")).toBe("sans-serif");
      expect(result.warnings).toEqual([documentWarnings.fontIntegrity]);
      scope.release();
      expect(add).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
    },
  );
});
