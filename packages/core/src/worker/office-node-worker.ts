import { type AssetIntegrityMap, verifyAssetSha256 } from "../asset-integrity.js";
import { VellumError } from "../errors.js";
import { resolveSafeWasmBaseUrl } from "../url-policy.js";
import { getOfficeWasmModule } from "./office-wasm-bridge.js";
import type { OfficeWorkerRequest, OfficeWorkerResponse } from "./office-worker.js";
import type { VellumCoreModule } from "./pdfium-types.js";

export interface OfficeWorkerHandlers {
  onMessage: (data: OfficeWorkerResponse) => void;
  onError: () => void;
}

export interface OfficeWorkerHandle {
  postMessage(message: OfficeWorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
  setHandlers(handlers: OfficeWorkerHandlers | null): void;
  ref?(): void;
  unref?(): void;
}

export interface NodeMessagePort {
  on(event: "message", handler: (request: OfficeWorkerRequest) => void): void;
  postMessage(response: OfficeWorkerResponse, transfer?: Transferable[]): void;
}

interface NodeWorkerInstance {
  on(event: "message", handler: (data: OfficeWorkerResponse) => void): void;
  on(event: "error" | "messageerror", handler: () => void): void;
  on(event: "exit", handler: (code: number) => void): void;
  removeAllListeners(): void;
  postMessage(message: OfficeWorkerRequest, transfer?: Transferable[]): void;
  terminate(): Promise<number>;
  ref(): void;
  unref(): void;
}

interface NodeWorkerThreadsModule {
  // biome-ignore lint/style/useNamingConvention: Node worker_threads export
  Worker: new (
    url: URL,
    options?: { execArgv?: string[] },
  ) => NodeWorkerInstance;
  parentPort: NodeMessagePort | null;
}

interface NodeFsModule {
  existsSync(path: string | URL): boolean;
  readFileSync(path: string | URL): Uint8Array;
}

interface NodePathModule {
  dirname(path: string): string;
  resolve(...segments: string[]): string;
}

interface NodeUrlModule {
  fileURLToPath(url: string | URL): string;
  pathToFileURL(path: string): URL;
}

type VellumCoreFactory = (opts?: {
  locateFile?: (file: string) => string;
  instantiateWasm?: (
    imports: WebAssembly.Imports,
    receive: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void,
  ) => void;
}) => Promise<VellumCoreModule>;

function getNodeBuiltin<T>(specifier: string): T | undefined {
  const runtime = globalThis as typeof globalThis & {
    process?: { getBuiltinModule?(name: string): unknown };
  };
  return runtime.process?.getBuiltinModule?.(specifier) as T | undefined;
}

/** True in headless Node runtimes without a browser `Worker` or `location` global. */
export function canUseNodeOfficeWorker(): boolean {
  if (typeof Worker !== "undefined" || typeof location !== "undefined") return false;
  if (getOfficeWasmModule() !== null) return false;
  return getNodeBuiltin<NodeWorkerThreadsModule>("node:worker_threads") !== undefined;
}

export function getNodeParentPort(): NodeMessagePort | null {
  return getNodeBuiltin<NodeWorkerThreadsModule>("node:worker_threads")?.parentPort ?? null;
}

function resolveFromCurrentDir(...segments: string[]): URL | null {
  const pathMod = getNodeBuiltin<NodePathModule>("node:path");
  const urlMod = getNodeBuiltin<NodeUrlModule>("node:url");
  if (!pathMod || !urlMod) return null;
  const currentDir = pathMod.dirname(urlMod.fileURLToPath(import.meta.url));
  return urlMod.pathToFileURL(pathMod.resolve(currentDir, ...segments));
}

function resolveNodeOfficeWorkerEntryUrl(): URL {
  const fs = getNodeBuiltin<NodeFsModule>("node:fs");
  const sibling = resolveFromCurrentDir("office-worker.js");
  if (sibling && fs?.existsSync(sibling)) return sibling;
  const distFallback = resolveFromCurrentDir("..", "..", "dist", "worker", "office-worker.js");
  if (distFallback && fs?.existsSync(distFallback)) return distFallback;
  if (sibling) return sibling;
  throw new VellumError("OFFICE_WORKER_FAILED", "Could not resolve Node Office Worker entry.");
}

function sanitizedWorkerExecArgv(): string[] | undefined {
  const proc = (globalThis as { process?: { execArgv?: string[] } }).process;
  const argv = proc?.execArgv;
  if (!argv?.some((arg) => arg === "--input-type" || arg.startsWith("--input-type="))) {
    return undefined;
  }
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg || arg.startsWith("--input-type=")) continue;
    if (arg === "--input-type") {
      i += 1;
      continue;
    }
    out.push(arg);
  }
  return out;
}

export function createNodeOfficeWorker(): OfficeWorkerHandle {
  const threads = getNodeBuiltin<NodeWorkerThreadsModule>("node:worker_threads");
  if (!threads) {
    throw new VellumError("OFFICE_WORKER_FAILED", "Node worker_threads is unavailable.");
  }
  const url = resolveNodeOfficeWorkerEntryUrl();
  const execArgv = sanitizedWorkerExecArgv();
  const worker = new threads.Worker(url, execArgv ? { execArgv } : undefined);
  let active = true;
  return {
    postMessage(message, transfer) {
      worker.postMessage(message, transfer);
    },
    terminate() {
      active = false;
      worker.removeAllListeners();
      void worker.terminate();
    },
    setHandlers(handlers) {
      worker.removeAllListeners();
      if (!handlers) return;
      worker.on("message", handlers.onMessage);
      worker.on("error", handlers.onError);
      worker.on("messageerror", handlers.onError);
      worker.on("exit", () => {
        if (active) handlers.onError();
      });
    },
    ref() {
      worker.ref();
    },
    unref() {
      worker.unref();
    },
  };
}

function hasWasmArtifacts(dir: URL | null): boolean {
  if (!dir) return false;
  const fs = getNodeBuiltin<NodeFsModule>("node:fs");
  return Boolean(
    fs?.existsSync(new URL("vellum_core.wasm", `${dir.href}/`)) &&
      fs?.existsSync(new URL("vellum_core.mjs", `${dir.href}/`)),
  );
}

function resolveLocalWasmDir(trimmed: string): string {
  const pathMod = getNodeBuiltin<NodePathModule>("node:path");
  const urlMod = getNodeBuiltin<NodeUrlModule>("node:url");
  if (!pathMod || !urlMod) {
    throw new VellumError("WASM_LOAD_FAILED", "Node path/url builtins unavailable.");
  }
  const resolved = urlMod.pathToFileURL(pathMod.resolve(trimmed, "wasm"));
  if (hasWasmArtifacts(resolved)) return resolved.href;
  const bundled = resolveFromCurrentDir("..", "..", "assets", "wasm");
  return bundled && hasWasmArtifacts(bundled) ? bundled.href : resolved.href;
}

/**
 * Resolves the local `wasm/` directory URL for Node `worker_threads` hosts.
 * Supports explicit `http(s)://` URLs (validated by `resolveSafeWasmBaseUrl`),
 * `file://` URLs, local filesystem directories, or the package's bundled `assets/wasm`.
 */
export function resolveNodeWasmBaseUrl(
  assetsPath?: string,
  allowedAssetOrigins?: readonly string[],
  requireDefault = false,
): string | undefined {
  if (assetsPath !== undefined) {
    const trimmed = assetsPath.trim();
    if (/^https?:\/\//i.test(trimmed)) {
      return resolveSafeWasmBaseUrl(trimmed, allowedAssetOrigins);
    }
    if (/^file:\/\//i.test(trimmed)) {
      const normalized = trimmed.replace(/\/+$/, "");
      try {
        return new URL(`${normalized}/wasm`).href;
      } catch (cause) {
        throw new VellumError("WASM_LOAD_FAILED", "Invalid file:// assetsPath.", { cause });
      }
    }
    return resolveLocalWasmDir(trimmed);
  }

  const defaultDir = resolveFromCurrentDir("..", "..", "assets", "wasm");
  if (!defaultDir) return undefined;
  return hasWasmArtifacts(defaultDir) || requireDefault ? defaultDir.href : undefined;
}

/** Loads `vellum_core.mjs` + `vellum_core.wasm` from a local `file://` base URL inside Node. */
export async function loadNodeVellumCoreModule(
  wasmBaseUrl: string,
  assetIntegrity?: AssetIntegrityMap,
): Promise<VellumCoreModule> {
  const fs = getNodeBuiltin<NodeFsModule>("node:fs");
  if (!fs) {
    throw new VellumError("WASM_LOAD_FAILED", "Node fs builtin unavailable for file:// WASM load.");
  }
  const base = wasmBaseUrl.replace(/\/+$/, "");
  const wasmUrl = new URL(`${base}/vellum_core.wasm`);
  const mjsUrl = new URL(`${base}/vellum_core.mjs`);

  const wasmBytes = new Uint8Array(fs.readFileSync(wasmUrl));
  verifyAssetSha256(wasmBytes, assetIntegrity?.["vellum_core.wasm"], "vellum_core.wasm");
  if (assetIntegrity?.["vellum_core.mjs"] !== undefined) {
    const mjsBytes = new Uint8Array(fs.readFileSync(mjsUrl));
    verifyAssetSha256(mjsBytes, assetIntegrity["vellum_core.mjs"], "vellum_core.mjs");
  }

  const compiled = await WebAssembly.compile(wasmBytes);
  const imported = (await import(/* @vite-ignore */ mjsUrl.href)) as {
    default: VellumCoreFactory;
  };
  return imported.default({
    locateFile: (file) => `${base}/${file}`,
    instantiateWasm: (imports, receive) =>
      receive(new WebAssembly.Instance(compiled, imports), compiled),
  });
}
