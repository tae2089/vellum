import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { setOfficeWasmModule } from "../src/worker/office-wasm-bridge.js";
import type { OfficeWorkerRequest, OfficeWorkerResponse } from "../src/worker/office-worker.js";
import { parseDocxOffThread } from "../src/worker/office-worker-client.js";
import { officeFrame } from "./helpers/wasm-frames.js";

function installMockDocxWasm() {
  const heap = new Uint8Array(64 * 1024);
  const strings = new Map<number, string>();
  let nextPtr = 16;
  setOfficeWasmModule({
    // biome-ignore lint/style/useNamingConvention: Emscripten heap mock
    HEAPU8: heap,
    _malloc: (size: number) => {
      const ptr = nextPtr;
      nextPtr += Math.max(8, size);
      return ptr;
    },
    _free: () => {},
    // biome-ignore lint/style/useNamingConvention: Emscripten heap mock
    UTF8ToString: (ptr: number) => strings.get(ptr) ?? "",
    // biome-ignore lint/style/useNamingConvention: Emscripten heap mock
    _vellum_rs_free_string: (ptr: number) => {
      strings.delete(ptr);
    },
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_free_bytes: () => {},
    // biome-ignore lint/style/useNamingConvention: Rust C ABI export
    _vellum_rs_parse_docx_archive_bin: (
      _bp: number,
      _bl: number,
      namePtr: number,
      _opts: number,
      lengthPtr: number,
    ) => {
      const ptr = nextPtr++;
      const title = strings.get(namePtr) || "fixture.docx";
      const frame = officeFrame("VDW1", {
        ok: true,
        document: {
          title,
          addParagraphSpacing: false,
          pageSetup: {
            widthPt: 595,
            heightPt: 842,
            marginTop: 54,
            marginRight: 54,
            marginBottom: 54,
            marginLeft: 54,
            headers: { defaultText: "" },
            footers: { defaultText: "" },
          },
          blocks: [],
          headerText: "",
          footerText: "",
          headers: { defaultText: "" },
          footers: { defaultText: "" },
          comments: [],
          parserPath: "wasm",
        },
      });
      heap.set(frame, ptr);
      new DataView(heap.buffer).setUint32(lengthPtr, frame.length, true);
      return ptr;
    },
  });
}

const fixture = buildStoredZip([
  {
    name: "word/document.xml",
    data: new TextEncoder().encode("<w:document><w:body><w:p/></w:body></w:document>"),
  },
]);
const content = "Synthetic Office asset";
const digest = createHash("sha256").update(content).digest("hex");
const base = "https://viewer.invalid/vellum-assets/wasm";
const failure = { name: "VellumError", code: "WASM_LOAD_FAILED" };

beforeEach(() => {
  vi.stubGlobal("location", new URL("https://viewer.invalid/demo/"));
});

afterEach(() => {
  setOfficeWasmModule(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Office asset checks on no Worker (#1159)", () => {
  beforeEach(() => {
    vi.stubGlobal("Worker", undefined);
    installMockDocxWasm();
  });

  it("respects an explicit origin-root assetsPath", async () => {
    const fetchAsset = vi.fn(async () => new Response(content));
    vi.stubGlobal("fetch", fetchAsset);
    await parseDocxOffThread(fixture, "root.docx", {
      assetsPath: "",
      assetIntegrity: { "vellum_core.wasm": digest },
    });
    expect(fetchAsset).toHaveBeenCalledWith("https://viewer.invalid/wasm/vellum_core.wasm");
  });

  it("checks both assets before WASM parsing and keeps an input snapshot", async () => {
    const fetchAsset = vi.fn(async () => new Response(content));
    vi.stubGlobal("fetch", fetchAsset);
    const compile = vi.spyOn(WebAssembly, "compile");
    const input = fixture.slice();
    const assetIntegrity = { "vellum_core.wasm": digest, "vellum_core.mjs": digest };
    const open = parseDocxOffThread(input, "fixture.docx", { assetIntegrity });
    input.fill(0);
    assetIntegrity["vellum_core.mjs"] = "";
    await expect(open).resolves.toMatchObject({ parserPath: "wasm" });
    expect(fetchAsset.mock.calls).toEqual([
      [`${base}/vellum_core.wasm`],
      [`${base}/vellum_core.mjs`],
    ]);
    expect(compile).not.toHaveBeenCalled();
  });

  it.each([
    ["vellum_core.mjs", ""],
    ["vellum_core.wasm", "0".repeat(64)],
  ])("rejects an invalid %s digest", async (name, hash) => {
    vi.stubGlobal("fetch", async () => new Response(content));
    await expect(
      parseDocxOffThread(fixture, "fixture.docx", { assetIntegrity: { [name]: hash } }),
    ).rejects.toMatchObject(failure);
  });

  it("reports HTTP and network failures and leaves unconfigured parsing unchanged", async () => {
    const fetchAsset = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockRejectedValueOnce(new TypeError("Offline"));
    vi.stubGlobal("fetch", fetchAsset);
    const options = { assetsPath: "/office", assetIntegrity: { "vellum_core.mjs": digest } };
    await expect(parseDocxOffThread(fixture, "file.docx", options)).rejects.toMatchObject(failure);
    await expect(parseDocxOffThread(fixture, "file.docx", options)).rejects.toMatchObject(failure);
    await expect(parseDocxOffThread(fixture, "file.docx")).resolves.toMatchObject({
      parserPath: "wasm",
    });
    expect(fetchAsset).toHaveBeenCalledTimes(2);
    expect(fetchAsset).toHaveBeenCalledWith("https://viewer.invalid/office/wasm/vellum_core.mjs");
  });
});

it("reports a failed required Office initialization instead of optional fallback (#1159)", async () => {
  const postMessage = vi.fn<(message: OfficeWorkerResponse) => void>();
  const scope = {
    postMessage,
    onmessage: undefined as undefined | ((event: { data: OfficeWorkerRequest }) => Promise<void>),
  };
  vi.stubGlobal("self", scope);
  vi.stubGlobal("fetch", async () => new Response(content));
  await import("../src/worker/office-worker.js");
  expect(postMessage).toHaveBeenCalledWith({ kind: "ready" });
  for (const name of ["vellum_core.mjs", "vellum_core.wasm"]) {
    await scope.onmessage?.({
      data: { id: 1, kind: "init-wasm", wasmBaseUrl: base, assetIntegrity: { [name]: "" } },
    });
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 1, ok: false, code: "WASM_LOAD_FAILED" }),
    );
  }
});
