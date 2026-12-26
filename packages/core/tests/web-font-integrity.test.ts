import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { documentWarnings } from "../src/document-warnings.js";
import { snapshotEngineLoad } from "../src/engine-state.js";
import { rewriteSvgWithWebFonts, WebFontLoader } from "../src/fonts/font-loader.js";

const primary = new Uint8Array([1, 2, 3]);
const other = new Uint8Array([10, 20, 30]);
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const expected = digest(primary);
const rejected = [documentWarnings.fontIntegrity];

function setup(
  options: {
    fontIntegrity?: Record<string, string>;
    fallback?: boolean;
    missing?: "manifest" | "asset";
  } = {},
) {
  const constructed = vi.fn();
  const added = vi.fn();
  vi.stubGlobal(
    "FontFace",
    class {
      constructor(
        readonly family: string,
        readonly bytes: ArrayBuffer,
      ) {
        constructed(family, Array.from(new Uint8Array(bytes)));
      }
      async load() {
        return this;
      }
    },
  );
  vi.stubGlobal("document", { fonts: { add: added } });
  const fetchImpl = vi.fn<typeof fetch>(async (input) => {
    if (String(input).endsWith("/fonts.json")) {
      if (options.missing === "manifest") return new Response(null, { status: 404 });
      return Response.json({
        fontList: [
          {
            id: "one",
            family: "Example",
            file: "one.ttf",
            sha256: expected,
            fontIntegrity: expected,
          },
          { id: "two", family: "Spare", file: "two.ttf" },
        ],
        fallback: options.fallback ? "two" : undefined,
      });
    }
    if (options.missing === "asset") return new Response(null, { status: 404 });
    return new Response(String(input).endsWith("/one.ttf") ? primary : other);
  });
  const loader = new WebFontLoader({ fetchImpl, fontIntegrity: options.fontIntegrity });
  const load = (policy?: Record<string, string>) =>
    loader.loadFontsForDocument(["Example", "Example"], "/fonts", policy);
  return { constructed, added, fetchImpl, load };
}

afterEach(() => vi.unstubAllGlobals());

describe("host font checksums (#1146)", () => {
  it("preserves unconfigured loading and rechecks previously cached bytes before constructing a face", async () => {
    const { load, fetchImpl, constructed, added } = setup();
    const legacy = await load();
    expect(legacy.familyMap.get("Example")).toBe("Example");
    expect(constructed).toHaveBeenCalledTimes(1);
    expect((await load({ one: digest(other) })).warnings).toEqual(rejected);
    expect(added).toHaveBeenCalledTimes(1);
    const ok = await load({ one: `SHA256:${expected.toUpperCase()}` });
    expect(ok.warnings).toBeUndefined();
    expect(ok.familyMap.get("Example")).toBe(`vellum-verified-${expected}`);
    expect(constructed).toHaveBeenLastCalledWith(`vellum-verified-${expected}`, [1, 2, 3]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    ok.loadedAssets[0].bytes.fill(99);
    expect((await load({ one: expected })).loadedAssets[0].bytes).toEqual(primary);
    expect(added).toHaveBeenCalledTimes(2);
  });

  it("snapshots mutable deployment settings per load and applies new checks to the cache", async () => {
    const policy = { one: expected };
    const { load, fetchImpl, added } = setup({ fontIntegrity: policy });
    const pending = load();
    const engine = snapshotEngineLoad({ fontIntegrity: policy }, []);
    policy.one = digest(other);
    expect(engine.options.fontIntegrity).toEqual({ one: expected });
    expect((await pending).warnings).toBeUndefined();
    const denied = await load();
    expect(denied.warnings).toEqual(rejected);
    expect(denied.familyMap.get("Example")).toBe("sans-serif");
    expect(denied.loadedAssets).toHaveLength(0);
    expect(added).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([{}, { one: "" }, { one: "invalid" }, { two: expected }])(
    "rejects a missing or malformed host entry without using manifest hashes (%j)",
    async (policy) => {
      const { load, fetchImpl, constructed } = setup();
      const result = await load(policy);
      expect(result.warnings).toEqual(rejected);
      expect(result.loadedAssets).toHaveLength(0);
      expect(constructed).not.toHaveBeenCalled();
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["asset", "manifest"] as const)("reports an unavailable %s", async (missing) => {
    const { load, added } = setup({ missing });
    expect((await load({ one: expected })).warnings).toEqual(rejected);
    expect(added).not.toHaveBeenCalled();
  });

  it("excludes unchecked files even when the verification API is unavailable", async () => {
    const { load, constructed } = setup({ fallback: true });
    vi.stubGlobal("crypto", undefined);
    const result = await load({ one: expected, two: digest(other) });
    expect(result.warnings).toEqual(rejected);
    expect(result.loadedAssets).toHaveLength(0);
    expect(constructed).not.toHaveBeenCalled();
  });

  it("registers and reports only a verified fallback", async () => {
    const { load, constructed } = setup({ fallback: true });
    const result = await load({ one: digest(other), two: digest(other) });
    expect(result.warnings).toEqual([documentWarnings.fontIntegrityFallback]);
    expect(result.loadedAssets.map((a) => a.entry.id)).toEqual(["two"]);
    expect(constructed).toHaveBeenCalledExactlyOnceWith(
      `vellum-verified-${digest(other)}`,
      [10, 20, 30],
    );
    expect(result.familyMap.get("Example")).toBe(`vellum-verified-${digest(other)}`);
  });

  it("keeps verified weight variants together without retaining an excluded face on reload", async () => {
    const { load, fetchImpl, constructed } = setup();
    fetchImpl.mockResolvedValueOnce(
      Response.json({
        fontList: [
          { id: "one", family: "Example", file: "one.ttf", weight: "400" },
          { id: "two", family: "Example", file: "two.ttf", weight: "700" },
        ],
      }),
    );
    const result = await load({ one: expected, two: digest(other) });
    expect(result.warnings).toBeUndefined();
    const mapped = result.familyMap.get("Example");
    expect(constructed.mock.calls.map((c) => c[0])).toEqual([mapped, mapped]);
    const next = await load({ one: expected });
    expect(next.familyMap.get("Example")).not.toBe(mapped);
    expect(next.loadedAssets.map((a) => a.entry.weight)).toEqual(["400"]);
  });

  it("does not ask the browser for an older face by name when a matching family is denied", async () => {
    const { load } = setup();
    await load();
    const blocked = await load({});
    const svg = '<svg><text font-family="Example">Sample</text></svg>';
    expect(rewriteSvgWithWebFonts(svg, blocked.familyMap, blocked.loadedAssets, false)).toBe(
      '<svg><text font-family="sans-serif">Sample</text></svg>',
    );
  });
});
