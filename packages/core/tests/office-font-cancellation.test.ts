import { afterEach, describe, expect, it, vi } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { VellumEngine } from "../src/engine.js";
import { defaultWebFontLoader } from "../src/fonts/font-loader.js";
import { FontScope } from "../src/fonts/font-scope.js";

function email(subject: string) {
  return new File([`Subject: ${subject}\r\n\r\nSample message`], "sample.eml", {
    type: "message/rfc822",
  });
}

function candidate() {
  const xml =
    "<w:document><w:body><w:p><w:r><w:t>Candidate</w:t></w:r></w:p></w:body></w:document>";
  return buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]);
}

function holdFonts() {
  let resume!: () => void;
  let reached!: () => void;
  const pending = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const load = vi
    .spyOn(defaultWebFontLoader, "loadFontsForDocument")
    .mockImplementation(async () => {
      reached();
      await pending;
      return { familyMap: new Map(), loadedAssets: [] };
    });
  return { ready, resume, load };
}

afterEach(() => vi.restoreAllMocks());

describe.each(["empty", "email"])("DOCX font cancellation from %s (#1250)", (initial) => {
  it.each(["clear", "dispose", "load"] as const)(
    "releases the uncommitted scope immediately on %s",
    async (action) => {
      const engine = new VellumEngine({ customFontUrl: "/fonts" });
      if (initial === "email") await engine.load(email("Current"));
      const gate = holdFonts();
      const older = engine.load(candidate());
      await Promise.race([gate.ready, older]);
      expect(engine.getState().loading).toBe(true);
      expect(engine.getState().document?.title).toBe(initial === "email" ? "Current" : undefined);
      const scope = gate.load.mock.calls[0]?.[3];
      if (!(scope instanceof FontScope)) throw new Error("Missing candidate font scope");
      const release = vi.spyOn(scope, "release");
      const stale = expect(older).rejects.toMatchObject({ code: "DOCUMENT_OPEN_FAILED" });
      try {
        const next = action === "load" ? engine.load(email("Next")) : engine[action]();
        // Check in the same task, before either document load can resume.
        expect(release).toHaveBeenCalledOnce();
        await next;
      } finally {
        gate.resume();
        await stale;
      }
      const state = engine.getState();
      if (action === "load") {
        expect(state.document?.title).toBe("Next");
        expect((await engine.getPageText(0)).fullText).toContain("Sample message");
      } else {
        expect(state.document).toBeNull();
        expect(state.loaded).toBe(false);
      }
      engine.dispose();
      expect(release).toHaveBeenCalledOnce();
    },
  );
});
