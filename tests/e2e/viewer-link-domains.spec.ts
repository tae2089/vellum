import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { replaceDocument } from "./replace-document";

const linksPdf = path.resolve(process.cwd(), "tests/fixtures/links-sample.pdf");
const uri = "https://example.com";
const allowed = ["example.com"];
const blocked = ["docs.example.test"];

interface Options {
  splitMode?: boolean;
  allowedLinkDomains?: string[];
}

interface Fixture {
  update(next: Options): Promise<void>;
  unmount(): void;
}

async function mount(page: Page, url: string, split: boolean) {
  await page.goto(url);
  const options = (domains?: string[]): Options => ({
    ...(split ? { splitMode: true } : {}),
    ...(domains ? { allowedLinkDomains: domains } : {}),
  });
  const fixture = await page.evaluateHandle(
    async ({ split, initial }) => {
      const modulePath = split ? "/tests/mount-workspace.ts" : "/tests/mount-viewer.ts";
      const module = await import(modulePath);
      const mount = split ? module.mountWorkspace : module.mountViewer;
      return (await mount(initial)) as Fixture;
    },
    { split, initial: options(blocked) },
  );
  const panes = split
    ? ["primary", "secondary"].map((name) =>
        page.locator(`vellum-workspace vellum-viewer[data-pane="${name}"]`),
      )
    : [page.locator("vellum-viewer")];
  for (const pane of panes) await expect(pane).toBeVisible();
  await replaceDocument(panes[0], linksPdf);
  const update = (domains?: string[]) =>
    fixture.evaluate((app, next) => app.update(next), options(domains));
  const close = async () => {
    await fixture.evaluate((app) => app.unmount());
    await fixture.dispose();
  };
  return { panes, update, close };
}

function internal(pane: Locator) {
  return pane.locator('.link-layer button[data-dest-page="1"]');
}

function external(pane: Locator) {
  return pane.locator(`.link-layer a[href="${uri}"]`);
}

async function expectLinks(pane: Locator, permitted: boolean) {
  // Both annotations are on the first page. Wait for the link layer even when the URI is blocked.
  await expect(internal(pane)).toBeVisible({ timeout: 15_000 });
  await expect(pane.locator(".link-layer a")).toHaveCount(permitted ? 1 : 0);
  if (permitted) {
    await expect(external(pane)).toBeVisible();
    await expect(external(pane)).toHaveAttribute("target", "_blank");
    await expect(external(pane)).toHaveAttribute("rel", "noopener noreferrer");
  }
  return pane.evaluate((el) => (el as VellumViewerElement).getLoadEpoch());
}

async function expectNavigation(page: Page, pane: Locator) {
  // noopener links don't expose an opener, so observe the new page through the browser context.
  const [destination] = await Promise.all([
    page.context().waitForEvent("page"),
    external(pane).click(),
  ]);
  try {
    await expect(destination).toHaveURL(`${uri}/`);
    await expect(destination.getByRole("heading")).toHaveText("Local link destination");
  } finally {
    await destination.close();
  }
}

async function expectCanceled(pane: Locator) {
  const observed = await pane.evaluateHandle((host) => {
    const state = {
      detail: null as unknown,
      cancelable: false,
      clickPrevented: false,
    };
    host.addEventListener(
      "vellum-external-link",
      (event) => {
        state.detail = (event as CustomEvent).detail;
        state.cancelable = event.cancelable;
        event.preventDefault();
      },
      { once: true },
    );
    host.addEventListener(
      "click",
      (event) => {
        state.clickPrevented = event.defaultPrevented;
      },
      { once: true },
    );
    return state;
  });
  try {
    await external(pane).click();
    expect(await observed.jsonValue()).toEqual({
      detail: { uri, pageIndex: 0 },
      cancelable: true,
      clickPrevented: true,
    });
  } finally {
    await observed.dispose();
  }
}

for (const [framework, url] of [
  ["React", "/"],
  ["Vue", "http://localhost:5174/"],
] as const) {
  for (const split of [false, true]) {
    const surface = split ? "both workspace panes" : "the viewer";
    test(`${framework} updates PDF link domains in ${surface} without reloading (#1624)`, async ({
      page,
      context,
    }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.name));
      let navigations = 0;
      await context.route("https://example.com/**", (route) => {
        if (route.request().isNavigationRequest()) navigations++;
        return route.fulfill({
          contentType: "text/html",
          body: "<h1>Local link destination</h1>",
        });
      });
      const { panes, update, close } = await mount(page, url, split);
      try {
        const epochs = await Promise.all(panes.map((pane) => expectLinks(pane, false)));
        const change = async (domains: string[] | undefined, permitted: boolean) => {
          await update(domains);
          const current = await Promise.all(panes.map((pane) => expectLinks(pane, permitted)));
          expect(current).toEqual(epochs);
        };

        await change(allowed, true);
        for (const pane of panes) await expectNavigation(page, pane);
        expect(navigations).toBe(panes.length);

        // Revoke before each reset so keeping the previous list cannot produce a false positive.
        for (const domains of [[], undefined, allowed]) {
          await change(blocked, false);
          await change(domains, true);
          for (const pane of panes) await expectCanceled(pane);
        }

        // Exercise the old DOM before Lit removes the links on its next update.
        const stale = await page.evaluate((split) => {
          const host = split
            ? document.querySelector("vellum-workspace")
            : document.querySelector("vellum-viewer");
          if (!host) throw new Error("Missing link host");
          const viewers = split
            ? [...(host.shadowRoot?.querySelectorAll("vellum-viewer") ?? [])]
            : [host];
          let events = 0;
          host.addEventListener("vellum-external-link", () => events++);
          host.setAttribute("allowed-link-domains", "docs.example.test");
          const results = viewers.map((viewer) => {
            const anchor = viewer.shadowRoot?.querySelector(".link-layer a");
            if (!anchor) throw new Error("Expected an existing link");
            return ["click", "auxclick"].map((type) => {
              const event = new MouseEvent(type, {
                button: type === "click" ? 0 : 1,
                cancelable: true,
              });
              anchor.dispatchEvent(event);
              return event.defaultPrevented;
            });
          });
          return { events, results };
        }, split);
        expect(stale).toEqual({ events: 0, results: panes.map(() => [true, true]) });
        await change(blocked, false);
        for (const pane of panes) {
          await internal(pane).click();
          await expect(pane.locator(".page-input")).toHaveValue("2");
        }
        expect(navigations).toBe(panes.length);
        expect(context.pages()).toHaveLength(1);
      } finally {
        await close();
      }
      expect(errors).toEqual([]);
    });
  }
}
