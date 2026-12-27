import { expect, type Page, test } from "@playwright/test";
import type { VellumDiagnosticSummary } from "../../packages/core/src/errors.js";
import { getMessages } from "../../packages/core/src/i18n.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";

type Locale = "ko" | "en";
type Failure = "UNSUPPORTED_FORMAT" | "UNKNOWN";

async function observe(page: Page, locale: Locale) {
  const section = page.locator(`section[data-locale="${locale}"]`);
  const viewer = section.locator("vellum-viewer");
  const output = section.locator("output[data-count]");
  await expect(viewer).toBeVisible();
  await expect(viewer).toHaveJSProperty("locale", locale);
  const reads = await viewer.evaluate((el) => {
    let accesses = 0;
    el.dispatchEvent(
      new CustomEvent("viewer-error", {
        detail: {
          get message() {
            accesses++;
            return "synthetic-private-message";
          },
        },
      }),
    );
    return accesses;
  });
  expect(reads).toBe(0);
  const events = await viewer.evaluateHandle((el) => {
    const section = el.closest("section[data-locale]");
    if (!section) throw new Error("Missing diagnostic demo section");
    const log = {
      diagnostic: [] as { detail: unknown; keys: string[]; bubbles: boolean }[],
      bubbled: 0,
      legacy: [] as { code: string; raw: boolean }[],
    };
    el.addEventListener("viewer-diagnostic", (event) => {
      const detail = (event as CustomEvent).detail;
      log.diagnostic.push({
        detail: structuredClone(detail),
        keys: Object.getOwnPropertyNames(detail).sort(),
        bubbles: event.bubbles,
      });
    });
    section.addEventListener("viewer-diagnostic", () => log.bubbled++);
    // The existing bubbling event still carries the original error for the host.
    section.addEventListener("viewer-error", (event) => {
      const { code, message } = (event as CustomEvent).detail;
      log.legacy.push({ code, raw: message.includes("synthetic-private-") });
    });
    return log;
  });
  const history: VellumDiagnosticSummary[] = [];
  async function trigger(code: Failure) {
    await viewer.evaluate(async (el, code) => {
      const host = el as VellumViewerElement;
      const file = new File([new Uint8Array([1, 2, 3])], `synthetic-private-${host.locale}.xyz`, {
        type: "application/octet-stream",
      });
      if (code === "UNSUPPORTED_FORMAT") {
        // Real adapter selection rejects the file and includes its name in the raw error.
        await host.loadDocument(file);
        return;
      }
      const engine = host.getEngine();
      const load = engine.load;
      try {
        engine.load = async () => {
          const error = new Error("synthetic-private-decoder-message", {
            cause: new Error("synthetic-private-cause"),
          });
          throw Object.assign(error, {
            code: "synthetic-private-code",
            details: { fileName: file.name, path: "/synthetic-private-path" },
          });
        };
        await host.loadDocument(file);
      } finally {
        engine.load = load;
      }
    }, code);
    history.push({ code, message: getMessages(locale).errors[code], locale });
  }
  async function verify() {
    await expect(output).toHaveAttribute("data-count", String(history.length));
    const last = history.at(-1);
    expect(await output.textContent()).toBe(last ? JSON.stringify(last) : "");
    expect(await events.jsonValue()).toEqual({
      diagnostic: history.map((detail) => ({
        detail,
        keys: ["code", "locale", "message"],
        bubbles: false,
      })),
      bubbled: 0,
      legacy: history.map(({ code }) => ({ code, raw: true })),
    });
  }
  return { trigger, verify, events };
}

for (const [framework, url] of [
  ["React", "/?diagnostics=1"],
  ["Vue", "http://localhost:5174/?diagnostics=1"],
] as const) {
  test(`${framework} still calls the original error listener once when subscribed (#1251)`, async ({
    page,
  }) => {
    await page.goto(url.split("?")[0]);
    const viewer = page.locator("vellum-viewer");
    await expect(viewer).toBeVisible();
    const calls: string[] = [];
    page.on("console", (msg) => {
      if (msg.text() === `[demo-${framework.toLowerCase()}] Viewer error`) calls.push(msg.text());
    });
    const reads = await viewer.evaluate((el) => {
      let accesses = 0;
      el.dispatchEvent(
        new CustomEvent("viewer-error", {
          detail: {
            get message() {
              accesses++;
              return "synthetic legacy message";
            },
          },
        }),
      );
      return accesses;
    });
    expect(calls).toHaveLength(1);
    expect(reads).toBe(framework === "React" ? 0 : 1);
  });

  test(`${framework} reports one localized diagnostic per failure only to its own viewer (#1251)`, async ({
    page,
    baseURL,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.name));
    const origin = new URL(url, baseURL).origin;
    const unexpected: string[] = [];
    await page.route("**/*", (route) => {
      const request = route.request();
      if (
        new URL(request.url()).origin !== origin ||
        request.method() !== "GET" ||
        /synthetic-private-|UNSUPPORTED_FORMAT|UNKNOWN/.test(request.url())
      ) {
        unexpected.push(request.resourceType());
        return route.abort();
      }
      return route.continue();
    });
    await page.goto(url);
    const views = { ko: await observe(page, "ko"), en: await observe(page, "en") };
    try {
      await views.ko.verify();
      await views.en.verify();
      // Interleave instances and repeat the same failure after a framework re-render.
      for (const code of ["UNSUPPORTED_FORMAT", "UNKNOWN", "UNKNOWN"] as const) {
        for (const locale of ["ko", "en"] as const) {
          await views[locale].trigger(code);
          await views.ko.verify();
          await views.en.verify();
        }
      }
      expect(unexpected).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await views.ko.events.dispose();
      await views.en.events.dispose();
    }
  });
}
