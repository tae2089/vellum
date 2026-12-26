import { createHash } from "node:crypto";
import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { buildStoredZip } from "../../packages/core/src/adapters/docx/docx-serializer.js";
import {
  documentWarnings,
  missingPdfFontWarning,
} from "../../packages/core/src/document-warnings.js";
import { getMessages } from "../../packages/core/src/i18n.js";
import type { VellumViewerElement } from "../../packages/ui/src/vellum-viewer.js";
import {
  buildKoreanFontPdf,
  buildKoreanTestFont,
  buildLatinTestFont,
  koreanFontText,
} from "./korean-font-fixture";
import { replaceDocument } from "./replace-document";

type Integrity = Readonly<Record<string, string>>;
type Format = "pdf" | "docx";
type Result = "unrestricted" | "verified" | "blocked" | "fallback";

const requested = "HYSMyeongJo-Medium";
const family = "Vellum Sample";
const font = buildKoreanTestFont();
const digest = createHash("sha256").update(font).digest("hex");
const otherDigest = createHash("sha256").update(buildLatinTestFont()).digest("hex");
const verifiedFamily = `vellum-verified-${digest}`;
const directory = "/local-fonts";
const primary = { id: "primary", family, file: "primary.ttf" };
const substitute = { id: "substitute", family: "Vellum Alternative", file: "substitute.ttf" };

function buildDocx() {
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:body><w:p><w:r><w:rPr>
      <w:rFonts w:ascii="${requested}" w:eastAsia="${requested}"/><w:sz w:val="48"/>
    </w:rPr><w:t>${koreanFontText}</w:t></w:r></w:p></w:body></w:document>`;
  return Buffer.from(buildStoredZip([{ name: "word/document.xml", data: Buffer.from(xml) }]));
}

const samples = {
  pdf: { name: "sample.pdf", mimeType: "application/pdf", buffer: buildKoreanFontPdf() },
  docx: {
    name: "sample.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: buildDocx(),
  },
};

async function setPolicy(viewer: Locator, integrity?: Integrity) {
  await viewer.evaluate(
    async (element, { directory, policy }) => {
      const host = element as VellumViewerElement;
      host.locale = "en";
      host.customFontUrl = directory;
      host.fontIntegrity = policy;
      await host.updateComplete;
    },
    { directory, policy: integrity },
  );
}

async function setup(page: Page, fallback = false) {
  const requests: string[] = [];
  await page.context().route(`**${directory}/**`, (route) => {
    const file = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    requests.push(file);
    if (file === "fonts.json") {
      return route.fulfill({
        json: {
          fontList: fallback ? [primary, substitute] : [primary],
          matchPatterns: [{ match: "*", type: "wildcard", target: primary.id }],
          ...(fallback && { fallback: substitute.id }),
        },
      });
    }
    // The same bytes can be approved for one manifest ID and denied for another.
    if (file === primary.file || (fallback && file === substitute.file)) {
      return route.fulfill({ contentType: "font/ttf", body: font });
    }
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto("/");
  const viewer = page.locator("vellum-viewer");
  await expect(viewer).toBeVisible();
  // Observe native construction as well as registration. Rejecting a FontFace
  // only after the browser has parsed the bytes would be too late.
  const events = await page.evaluateHandle(() => {
    const constructed: string[] = [];
    const registered: string[] = [];
    window.FontFace = new Proxy(window.FontFace, {
      construct(target, args) {
        constructed.push(String(args[0]));
        return Reflect.construct(target, args);
      },
    });
    // WebKit can collect and recreate the document.fonts wrapper between loads.
    FontFaceSet.prototype.add = new Proxy(FontFaceSet.prototype.add, {
      apply(target, receiver, args) {
        const result = Reflect.apply(target, receiver, args);
        const face = args[0] as FontFace;
        if (face.status === "loaded" && document.fonts.has(face)) {
          registered.push(face.family.replace(/["']/g, ""));
        }
        return result;
      },
    });
    return { constructed, registered };
  });
  const registrations = () =>
    events.evaluate(({ constructed, registered }) => ({
      constructed: constructed.splice(0),
      registered: registered.splice(0),
    }));
  const open = async (format: Format, integrity?: Integrity) => {
    await setPolicy(viewer, integrity);
    await replaceDocument(viewer, samples[format]);
  };
  return { viewer, requests, registrations, open };
}

async function expectRendered(viewer: Locator, format: Format, result: Result) {
  const snapshot = await viewer.evaluate(async (element, format) => {
    const engine = (element as VellumViewerElement).getEngine();
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Missing 2D context");
    const used = new Set<string>();
    ctx.fillText = new Proxy(ctx.fillText, {
      apply(draw, receiver: CanvasRenderingContext2D, args) {
        if (String(args[0]).includes("한")) used.add(receiver.font);
        return Reflect.apply(draw, receiver, args);
      },
    });
    await engine.renderPage(0, canvas, { scale: 1, devicePixelRatio: 1 });
    const doc = engine.getState().document;
    const details = {
      text: (await engine.getPageText(0)).fullText.trim(),
      warnings: [...(doc?.warnings ?? [])].sort(),
    };
    if (format === "docx") {
      const exported = await engine.saveDocument();
      const embedded = new TextDecoder("latin1").decode(exported).includes("/FontFile2");
      return { ...details, format, used: [...used].join(" "), embedded };
    }
    const ink = (x: number, width: number) => {
      const { data } = ctx.getImageData(x, 80, width, 86);
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 145 && data[i + 3] > 200) count++;
      }
      return count;
    };
    return { ...details, format, latin: ink(224, 326), han: ink(80, 72), geul: ink(152, 72) };
  }, format);

  expect(snapshot.text).toBe(koreanFontText);
  const blocked = result === "blocked";
  const warnings: string[] = [];
  if (blocked) {
    warnings.push(documentWarnings.fontIntegrity);
    if (format === "pdf") warnings.push(missingPdfFontWarning(requested));
  }
  if (result === "fallback") warnings.push(documentWarnings.fontIntegrityFallback);
  expect(snapshot.warnings).toEqual(warnings.sort());
  if (snapshot.format === "pdf") {
    expect(snapshot.latin).toBeGreaterThan(400);
    for (const ink of [snapshot.han, snapshot.geul]) {
      if (blocked) expect(ink).toBe(0);
      else expect(ink).toBeGreaterThan(400);
    }
  } else {
    expect(snapshot.embedded).toBe(!blocked);
    if (blocked) {
      expect(snapshot.used).toContain("sans-serif");
      expect(snapshot.used).not.toContain(requested);
      expect(snapshot.used).not.toContain("vellum-verified-");
      expect(snapshot.used).not.toContain(family);
    } else {
      expect(snapshot.used).toContain(result === "unrestricted" ? family : verifiedFamily);
    }
  }
  await expectWarningBanner(viewer, warnings);
}

async function expectWarningBanner(viewer: Locator, warnings: string[]) {
  const banner = viewer.getByTestId("document-warnings-banner");
  if (!warnings.length) {
    await expect(banner).toHaveCount(0);
    return;
  }
  await expect(banner).toHaveRole("status");
  await banner.getByTestId("document-warnings-toggle").click();
  const list = banner.getByTestId("document-warnings-list");
  for (const warning of warnings) await expect(list).toContainText(warning);
  const key = warnings.includes(documentWarnings.fontIntegrity)
    ? documentWarnings.fontIntegrity
    : documentWarnings.fontIntegrityFallback;
  const translated = getMessages("ko").ui.documentWarningMessages?.[key];
  if (!translated) throw new Error("Missing Korean font warning");
  await viewer.evaluate((host) => {
    (host as VellumViewerElement).locale = "ko";
  });
  await expect(list).toContainText(translated);
}

const noRegistration = { constructed: [], registered: [] };
function expectedRegistration(format: Format, label: string) {
  return format === "docx" ? { constructed: [label], registered: [label] } : noRegistration;
}

for (const format of ["pdf", "docx"] as const) {
  test(`${format} rechecks the host allowlist on reopen after cached legacy and verified loads (#1146)`, async ({
    page,
  }) => {
    const { viewer, registrations, open } = await setup(page);
    await open(format);
    await expectRendered(viewer, format, "unrestricted");
    expect(await registrations()).toEqual(expectedRegistration(format, family));
    await open(format, { primary: digest });
    await expectRendered(viewer, format, "verified");
    expect(await registrations()).toEqual(expectedRegistration(format, verifiedFamily));
    await open(format, { primary: otherDigest });
    await expectRendered(viewer, format, "blocked");
    expect(await registrations()).toEqual(noRegistration);
  });

  test(`${format} skips a font whose manifest ID is absent even if another ID has the right hash (#1146)`, async ({
    page,
  }) => {
    const { viewer, requests, registrations, open } = await setup(page);
    await open(format, { unrelated: digest });
    expect(requests).not.toContain(primary.file);
    await expectRendered(viewer, format, "blocked");
    expect(await registrations()).toEqual(noRegistration);
  });

  test(`${format} skips a mismatched face before registration and selects only the verified fallback (#1146)`, async ({
    page,
  }) => {
    const { viewer, requests, registrations, open } = await setup(page, true);
    await open(format, { primary: otherDigest, substitute: digest });
    expect(requests).toContain(primary.file);
    expect(requests).toContain(substitute.file);
    await expectRendered(viewer, format, "fallback");
    expect(await registrations()).toEqual(expectedRegistration(format, verifiedFamily));
  });
}

test("HWP reports a mismatch during rendering and leaves the unverified font out of its SVG (#1146)", async ({
  page,
}) => {
  const { viewer, requests, registrations } = await setup(page);
  const observed = await page.evaluateHandle((encoded) => {
    const checks: Promise<boolean>[] = [];
    URL.createObjectURL = new Proxy(URL.createObjectURL, {
      apply(create, receiver, args) {
        const blob = args[0];
        if (blob instanceof Blob && blob.type.startsWith("image/svg+xml")) {
          checks.push(blob.text().then((svg) => svg.includes(encoded)));
        }
        return Reflect.apply(create, receiver, args);
      },
    });
    return checks;
  }, font.toString("base64"));
  await setPolicy(viewer, { primary: otherDigest });
  await replaceDocument(viewer, path.resolve("tests/fixtures/korean-sample.hwp"));
  const warnings = await viewer.evaluate(async (host) => {
    const engine = (host as VellumViewerElement).getEngine();
    await engine.renderPage(0, document.createElement("canvas"));
    return engine.getState().document?.warnings ?? [];
  });
  const embedded = await observed.evaluate((checks) => Promise.all(checks));
  expect(embedded.length).toBeGreaterThan(0);
  expect(embedded).not.toContain(true);
  expect(requests).toContain(primary.file);
  expect(await registrations()).toEqual(noRegistration);
  expect(warnings).toEqual([documentWarnings.fontIntegrity]);
  await expectWarningBanner(viewer, warnings);
});
