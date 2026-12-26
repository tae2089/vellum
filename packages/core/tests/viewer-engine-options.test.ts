import { afterEach, describe, expect, it, vi } from "vitest";
import { EmailDocumentAdapter } from "../src/adapters/email-adapter.js";
import { VellumEngine } from "../src/engine.js";
import { VellumError } from "../src/errors.js";
import type { DocumentAdapter, DocumentInfo, EngineOptions } from "../src/types.js";

const bytes = new Uint8Array([1]);
const unsupported = { code: "UNSUPPORTED_FORMAT" };

function info(title: string): DocumentInfo {
  return {
    title,
    mimeType: "application/test",
    pageCount: 1,
    pages: [{ pageIndex: 0, width: 300, height: 400, rotation: 0 }],
    outline: [],
  };
}

function adapter(id: string) {
  return {
    id,
    canHandle: vi.fn(() => true),
    load: vi.fn<DocumentAdapter["load"]>().mockResolvedValue(info(id)),
    renderPage: vi.fn<DocumentAdapter["renderPage"]>(),
    verifySignatures: vi.fn<NonNullable<DocumentAdapter["verifySignatures"]>>().mockResolvedValue({
      hasSignatures: false,
      allValidStructure: false,
      signatures: [],
    }),
    dispose: vi.fn(),
  } satisfies DocumentAdapter;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Per-document viewer options (#1637)", () => {
  it("distinguishes an omitted allowlist from an empty one and rechecks registered adapters", async () => {
    const first = adapter("first");
    const second = adapter("second");
    let allowed: string[] | undefined = [];
    const engine = new VellumEngine({
      adapters: [first],
      get allowedAdapters() {
        return allowed;
      },
    });
    engine.registerAdapter(second);
    await expect(engine.load(bytes)).rejects.toMatchObject(unsupported);
    expect(first.canHandle).not.toHaveBeenCalled();
    allowed = ["second"];
    // Registration while denied must not silently take effect later.
    await expect(engine.load(bytes)).rejects.toMatchObject(unsupported);
    expect(second.canHandle).not.toHaveBeenCalled();
    engine.registerAdapter(second);
    await expect(engine.load(bytes)).resolves.toMatchObject({ title: "second" });
    allowed[0] = "first";
    await expect(engine.load(bytes)).resolves.toMatchObject({ title: "first" });
    expect(second.canHandle).toHaveBeenCalledOnce();
    allowed = [];
    await expect(engine.load(bytes)).rejects.toMatchObject(unsupported);
    expect(engine.getState().document?.title).toBe("first");
    allowed = undefined;
    await expect(engine.load(bytes)).resolves.toMatchObject({ title: "second" });
    expect(second.load.mock.calls.at(-1)?.[1].allowedAdapters).toBeUndefined();
    engine.dispose();
  });

  it("copies all four options before notifying loading subscribers", async () => {
    const target = adapter("fixture");
    const ids = [target.id];
    const origins = ["https://assets.example.invalid"];
    const roots = ["root-a"];
    let hidden = true;
    const engine = new VellumEngine({
      adapters: [target],
      get allowedAdapters() {
        return ids;
      },
      get allowedAssetOrigins() {
        return origins;
      },
      get trustedRootFingerprints() {
        return roots;
      },
      get hideAddressHeaders() {
        return hidden;
      },
    });
    const unsubscribe = engine.subscribe(({ loading }) => {
      if (!loading) return;
      ids.length = 0;
      origins.length = 0;
      roots.length = 0;
      hidden = false;
    });
    await engine.load(bytes);
    unsubscribe();
    const first = target.load.mock.calls[0]?.[1];
    expect(first).toMatchObject({
      allowedAdapters: ["fixture"],
      allowedAssetOrigins: ["https://assets.example.invalid"],
      trustedRootFingerprints: ["root-a"],
      hideAddressHeaders: true,
    });
    await expect(engine.load(bytes)).rejects.toMatchObject(unsupported);
    await engine.verifySignatures();
    expect(target.verifySignatures).toHaveBeenLastCalledWith({
      trustedRootFingerprints: ["root-a"],
    });
    ids.push(target.id);
    await engine.load(bytes);
    expect(target.load.mock.calls[1]?.[1]).toMatchObject({
      allowedAdapters: ["fixture"],
      allowedAssetOrigins: [],
      trustedRootFingerprints: [],
      hideAddressHeaders: false,
    });
    await engine.verifySignatures();
    expect(target.verifySignatures).toHaveBeenLastCalledWith({ trustedRootFingerprints: [] });
    engine.dispose();
  });

  it("uses only the active document's defaults after failed and superseded loads", async () => {
    const target = adapter("fixture");
    let roots: readonly string[] | undefined = ["original"];
    const engine = new VellumEngine({
      adapters: [target],
      get trustedRootFingerprints() {
        return roots;
      },
    });
    await engine.load(bytes);
    roots = ["failed"];
    const error = new VellumError("DOCUMENT_OPEN_FAILED", "Synthetic failure");
    target.load.mockRejectedValueOnce(error);
    await expect(engine.load(bytes)).rejects.toBe(error);
    await engine.verifySignatures();
    expect(target.verifySignatures).toHaveBeenLastCalledWith({
      trustedRootFingerprints: ["original"],
    });

    let release!: (doc: DocumentInfo) => void;
    const delayed = new Promise<DocumentInfo>((resolve) => {
      release = resolve;
    });
    let start!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    target.load.mockImplementationOnce(() => {
      start();
      return delayed;
    });
    roots = ["late"];
    const opening = engine.load(bytes);
    await started;
    await engine.verifySignatures();
    expect(target.verifySignatures).toHaveBeenLastCalledWith({
      trustedRootFingerprints: ["original"],
    });
    roots = ["current"];
    const current = await engine.load(bytes);
    release(info("late"));
    await opening;
    expect(engine.getState().document).toBe(current);
    await engine.verifySignatures({ trustedRootFingerprints: ["override"] });
    expect(target.verifySignatures).toHaveBeenLastCalledWith({
      trustedRootFingerprints: ["override"],
    });
    await engine.verifySignatures();
    expect(target.verifySignatures).toHaveBeenLastCalledWith({
      trustedRootFingerprints: ["current"],
    });

    // A callback can retain or mutate its arguments. Do not reuse that array for another check.
    target.verifySignatures.mock.calls.at(-1)?.[0]?.trustedRootFingerprints?.pop();
    await engine.verifySignatures();
    expect(target.verifySignatures).toHaveBeenLastCalledWith({
      trustedRootFingerprints: ["current"],
    });
    roots = undefined;
    await engine.load(bytes);
    await engine.verifySignatures();
    expect(target.verifySignatures).toHaveBeenLastCalledWith(undefined);
    engine.dispose();
  });

  it("applies the same allowlist to progressive open and ordinary format fallback", async () => {
    const pdf = {
      ...adapter("pdf-wasm"),
      loadProgressive: vi
        .fn<(_url: string, options: EngineOptions) => Promise<DocumentInfo>>()
        .mockResolvedValue(info("progressive")),
    };
    const fallback = adapter("fallback");
    const ids = ["fallback"];
    const origins = ["https://assets.example.invalid"];
    const roots = ["progressive-root"];
    const engine = new VellumEngine({
      adapters: [pdf, fallback],
      get allowedAdapters() {
        return ids;
      },
      get allowedAssetOrigins() {
        return origins;
      },
      get trustedRootFingerprints() {
        return roots;
      },
    });
    const fetch = vi.fn(async () => new Response("data", { headers: { "Content-Length": "4" } }));
    vi.stubGlobal("fetch", fetch);
    const open = () =>
      engine.load("https://example.invalid/input.pdf", { enableProgressiveStreaming: true });
    const first = open();
    ids[0] = pdf.id;
    await expect(first).resolves.toMatchObject({ title: "fallback" });
    expect(pdf.loadProgressive).not.toHaveBeenCalled();
    expect(pdf.canHandle).not.toHaveBeenCalled();
    expect(fallback.load).toHaveBeenCalledOnce();
    fetch.mockClear();
    const second = open();
    origins.length = 0;
    roots.length = 0;
    ids.length = 0;
    await expect(second).resolves.toMatchObject({ title: "progressive" });
    expect(pdf.loadProgressive.mock.calls[0]?.[1]).toMatchObject({
      allowedAdapters: ["pdf-wasm"],
      allowedAssetOrigins: ["https://assets.example.invalid"],
      trustedRootFingerprints: ["progressive-root"],
    });
    expect(fetch).not.toHaveBeenCalled();
    await expect(open()).rejects.toMatchObject(unsupported);
    expect(pdf.loadProgressive).toHaveBeenCalledOnce();
    expect(fallback.load).toHaveBeenCalledOnce();
    await engine.verifySignatures();
    expect(pdf.verifySignatures).toHaveBeenLastCalledWith({
      trustedRootFingerprints: ["progressive-root"],
    });
    engine.dispose();
  });
});

const mail = new File(
  [
    [
      "Subject: Test",
      "From: sender@example.invalid",
      "To: receiver@example.invalid",
      "Cc: copy@example.invalid",
      "Bcc: blind@example.invalid",
      "Reply-To: reply@example.invalid",
      "",
      "Visible body",
    ].join("\r\n"),
  ],
  "message.eml",
  { type: "message/rfc822" },
);

describe("Email address headers (#1637)", () => {
  it("updates the lazy email adapter on the next open without changing the active mail", async () => {
    let hidden = true;
    const engine = new VellumEngine({
      allowedAdapters: ["email"],
      get hideAddressHeaders() {
        return hidden;
      },
    });
    const first = engine.load(mail);
    hidden = false;
    await first;
    const hiddenText = (await engine.getPageText(0)).fullText;
    expect(hiddenText).toContain("Visible body");
    expect(hiddenText).not.toContain("@example.invalid");
    expect((await engine.search("sender")).matches).toHaveLength(0);
    await engine.load(mail);
    hidden = true;
    const shown = (await engine.getPageText(0)).fullText;
    expect(shown).toContain("sender@example.invalid");
    expect((await engine.search("sender")).matches).toHaveLength(1);
    await engine.load(mail);
    expect((await engine.getPageText(0)).fullText).toBe(hiddenText);
    engine.dispose();
  });

  it("respects a configured email adapter when the engine has no explicit preference", async () => {
    const email = new EmailDocumentAdapter({ hideAddressHeaders: true });
    const config: EngineOptions = { adapters: [email] };
    const engine = new VellumEngine(config);
    await engine.load(mail);
    expect((await engine.getPageText(0)).fullText).not.toContain("@example.invalid");
    config.hideAddressHeaders = false;
    await engine.load(mail);
    expect((await engine.getPageText(0)).fullText).toContain("sender@example.invalid");
    delete config.hideAddressHeaders;
    await engine.load(mail);
    expect((await engine.getPageText(0)).fullText).not.toContain("@example.invalid");
    email.setHideAddressHeaders(false);
    await engine.load(mail);
    expect((await engine.getPageText(0)).fullText).toContain("sender@example.invalid");
    engine.dispose();
  });

  it("never publishes visible addresses from a superseded email replacement", async () => {
    const email = new EmailDocumentAdapter();
    const config: EngineOptions = { adapters: [email], hideAddressHeaders: true };
    const engine = new VellumEngine(config);
    const active = await engine.load(mail);
    const load = email.load.bind(email);
    let parsed!: () => void;
    const ready = new Promise<void>((resolve) => {
      parsed = resolve;
    });
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(email, "load").mockImplementationOnce(async (source, options) => {
      const result = await load(source, options);
      parsed();
      await wait;
      return result;
    });
    config.hideAddressHeaders = false;
    const older = engine.load(mail);
    await Promise.race([ready, older]);
    expect((await engine.getPageText(0)).fullText).not.toContain("@example.invalid");
    config.allowedAdapters = [];
    await expect(engine.load(mail)).rejects.toMatchObject(unsupported);
    release();
    await older;
    expect(engine.getState().document).toBe(active);
    expect((await engine.search("sender")).matches).toHaveLength(0);
    engine.dispose();
  });
});
