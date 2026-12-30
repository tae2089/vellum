import { expect, type Page, test } from "@playwright/test";
import type { ViewerCommand, ViewerControlState } from "../../packages/ui/src/index.js";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import { button, form, nameField, openFile, sample } from "./edit-fixture";

type Handle = Pick<VellumViewerElement, "runCommand" | "getControlState">;
type Fixture = { getHandle(): Handle; update(props: object): void };
const fixture = "fixture" as keyof Window;

const update = (p: Page, props: object) =>
  p.evaluate(([key, next]) => (window[key] as unknown as Fixture).update(next), [
    fixture,
    props,
  ] as const);
const run = (p: Page, command: ViewerCommand) =>
  p.evaluate(([key, next]) => (window[key] as unknown as Fixture).getHandle().runCommand(next), [
    fixture,
    command,
  ] as const);
const state = (p: Page): Promise<ViewerControlState> =>
  p.evaluate((key) => (window[key] as unknown as Fixture).getHandle().getControlState(), fixture);

/** Everything that the default screen draws around the page. */
const BARS =
  ".toolbar, .viewer-dock, .annotation-toolbar, .tool-options, .phone-bar, .search-bar, .sidebar, .comments-panel, vellum-tools-hub[open]";
const visibleBars = (p: Page) => p.locator(BARS).filter({ visible: true });

async function openBare(p: Page, path: string) {
  await openFile(p, path);
  await expect(visibleBars(p)).not.toHaveCount(0);
  await update(p, { hideBars: true });
  await expect(visibleBars(p)).toHaveCount(0);
}

/** A button of the app, outside the viewer. */
async function ownButton(p: Page, command: ViewerCommand) {
  await p.evaluate(
    ([key, next]) => {
      const own = document.createElement("button");
      own.textContent = "Own";
      own.onclick = () => (window[key] as unknown as Fixture).getHandle().runCommand(next);
      document.body.prepend(own);
    },
    [fixture, command] as const,
  );
  return p.getByRole("button", { name: "Own", exact: true });
}

test("hides every bar and panel, also on a phone, and gives them back", async ({ page: p }) => {
  await openBare(p, sample);
  await expect(p.locator(".page-slot canvas").first()).toBeVisible();
  await p.setViewportSize({ width: 390, height: 844 });
  await expect(visibleBars(p)).toHaveCount(0);
  await p.setViewportSize({ width: 1280, height: 720 });
  await update(p, { hideBars: false });
  await expect(p.locator(".toolbar")).toBeVisible();
  await expect(p.locator(".sidebar")).toBeVisible();
});

test("opens a file from the empty screen without the bars", async ({ page: p }) => {
  await p.goto("/");
  await update(p, { hideBars: true });
  await expect(visibleBars(p)).toHaveCount(0);
  expect((await state(p)).available.commands).toEqual([]);
  expect(await run(p, { type: "rotate" })).toBe(false);
  await p.locator("#file-picker").setInputFiles(sample);
  await expect(p.locator(".page-slot canvas").first()).toBeVisible();
  expect(await state(p)).toMatchObject({ page: 1, openPanels: [] });
});

test("searches, rotates, fits and changes the view by command", async ({ page: p }) => {
  await openBare(p, sample);
  expect(await run(p, { type: "search-next" })).toBe(false);
  expect(await run(p, { type: "search", query: "한글" })).toBe(true);
  await expect.poll(async () => (await state(p)).search.total).toBeGreaterThan(0);
  await expect.poll(async () => (await state(p)).search.current).toBe(1);
  await expect(visibleBars(p)).toHaveCount(0);
  expect(await run(p, { type: "search", query: "" })).toBe(true);
  expect((await state(p)).search).toMatchObject({ query: "", total: 0, current: 0 });

  expect(await run(p, { type: "rotate" })).toBe(true);
  await expect.poll(async () => (await state(p)).rotation).toBe(90);
  expect(await run(p, { type: "view-mode", mode: "single" })).toBe(true);
  await expect.poll(async () => (await state(p)).viewMode).toBe("single");
  expect(await run(p, { type: "view-mode", mode: "unknown" as "single" })).toBe(false);
  const { zoom } = await state(p);
  expect(await run(p, { type: "fit", to: "page" })).toBe(true);
  await expect.poll(async () => (await state(p)).zoom).not.toBe(zoom);
});

test("annotates by command and tells the app what changed", async ({ page: p }) => {
  await openBare(p, form);
  await p.evaluate((key) => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    const el = (window[key] as unknown as Fixture).getHandle() as unknown as HTMLElement;
    el.addEventListener("control-state-change", (e) => {
      seen.push((e as CustomEvent<ViewerControlState>).detail.tool);
    });
  }, fixture);
  expect(await run(p, { type: "tool", tool: "rectangle" })).toBe(true);
  await expect.poll(() => state(p)).toMatchObject({ annotating: true, tool: "rectangle" });
  const box = await p.locator(".annotation-layer").first().boundingBox();
  if (!box) throw new Error("No annotation layer");
  await p.mouse.move(box.x + 120, box.y + 320);
  await p.mouse.down();
  await p.mouse.move(box.x + 220, box.y + 380, { steps: 5 });
  await p.mouse.up();
  await expect(p.locator(".annotation-layer [data-annot-id]").first()).toBeVisible();
  await expect(visibleBars(p)).toHaveCount(0);
  const seen = await p.evaluate(() => (window as unknown as { seen: string[] }).seen);
  expect(seen).toContain("rectangle");

  expect(await run(p, { type: "annotate", on: false })).toBe(true);
  await expect.poll(() => state(p)).toMatchObject({ annotating: false, tool: "select" });
});

test("opens one panel at a time beside the page", async ({ page: p }) => {
  await openBare(p, sample);
  expect(await run(p, { type: "panel", panel: "outline", open: true })).toBe(true);
  await expect.poll(async () => (await state(p)).openPanels).toEqual(["outline"]);
  await expect(p.locator(".sidebar")).toBeVisible();
  await run(p, { type: "panel", panel: "outline", open: false });
  await expect(p.locator(".sidebar")).toHaveCount(0);

  await run(p, { type: "panel", panel: "layers", open: true });
  await expect.poll(async () => (await state(p)).openPanels).toEqual(["layers"]);
  await run(p, { type: "panel", panel: "comments", open: true });
  await expect.poll(async () => (await state(p)).openPanels).toEqual(["comments"]);
  await expect(p.locator(".comments-panel")).toBeVisible();
  await expect(p.locator("vellum-tools-hub[open]")).toHaveCount(0);
});

test("returns the focus to the app's button when a panel closes", async ({ page: p }) => {
  await openBare(p, sample);
  const own = await ownButton(p, { type: "panel", panel: "layers", open: true });
  await own.click();
  const hub = p.locator("vellum-tools-hub[open]");
  await expect(hub).toBeVisible();
  await hub.getByRole("button").first().focus();
  await p.keyboard.press("Escape");
  await expect(hub).toHaveCount(0);
  await expect(own).toBeFocused();
});

test("brings covered comments back and returns the focus while another panel stays", async ({
  page: p,
}) => {
  await openBare(p, sample);
  await run(p, { type: "panel", panel: "comments", open: true });
  const own = await ownButton(p, { type: "panel", panel: "layers", open: true });
  await run(p, { type: "panel", panel: "thumbnails", open: true });
  await own.click();
  await expect.poll(async () => (await state(p)).openPanels).toEqual(["thumbnails", "layers"]);
  const hub = p.locator("vellum-tools-hub[open]");
  await hub.getByRole("button").first().focus();
  await p.keyboard.press("Escape");
  await expect(hub).toHaveCount(0);
  await expect(own).toBeFocused();

  await own.click();
  await expect(hub).toBeVisible();
  await run(p, { type: "panel", panel: "comments", open: true });
  await expect(p.locator(".comments-panel")).toBeVisible();
});

test("closes comments that a tool covers", async ({ page: p }) => {
  await openBare(p, sample);
  await run(p, { type: "panel", panel: "comments", open: true });
  await run(p, { type: "panel", panel: "layers", open: true });
  await expect.poll(async () => (await state(p)).openPanels).toEqual(["layers"]);
  await run(p, { type: "panel", panel: "comments", open: false });
  await run(p, { type: "panel", panel: "layers", open: false });
  await expect(p.locator("vellum-tools-hub[open]")).toHaveCount(0);
  await expect(p.locator(".comments-panel").filter({ visible: true })).toHaveCount(0);
  expect((await state(p)).openPanels).toEqual([]);
});

test("returns the focus to the button of each open panel", async ({ page: p }) => {
  await openBare(p, sample);
  const layers = await ownButton(p, { type: "panel", panel: "layers", open: true });
  await layers.click();
  const hub = p.locator("vellum-tools-hub[open]");
  await expect(hub).toBeVisible();
  await p.evaluate(() => {
    const pages = document.createElement("button");
    pages.textContent = "Own pages";
    pages.onclick = () =>
      (
        document.querySelector("vellum-viewer") as unknown as {
          runCommand(command: object): boolean;
        }
      ).runCommand({ type: "panel", panel: "thumbnails", open: true });
    document.body.prepend(pages);
  });
  await p.getByRole("button", { name: "Own pages" }).click();
  await expect.poll(async () => (await state(p)).openPanels).toEqual(["thumbnails", "layers"]);
  await hub.getByRole("button").first().focus();
  await p.keyboard.press("Escape");
  await expect(hub).toHaveCount(0);
  await expect(layers).toBeFocused();
});

test("closes the signature details with the bars", async ({ page: p }) => {
  await openFile(p, sample);
  await p.locator("vellum-viewer").evaluate((el) => {
    Object.assign(el, {
      signatureReport: { hasSignatures: true, signatures: [] },
      signaturePanelOpen: true,
    });
    (el as unknown as { requestUpdate(): void }).requestUpdate();
  });
  await expect(p.locator(".sig-panel")).toBeVisible();
  await update(p, { hideBars: true });
  await expect(p.locator(".sig-panel")).toHaveCount(0);
});

test("does not cover the page of a phone when the bars come back", async ({ page: p }) => {
  await p.setViewportSize({ width: 390, height: 844 });
  await openBare(p, sample);
  await update(p, { hideBars: false });
  await expect(p.locator(".toolbar")).toBeVisible();
  await expect(p.locator(".sidebar").filter({ visible: true })).toHaveCount(0);
});

test("keeps the limits for commands", async ({ page: p }) => {
  await openBare(p, form);
  await update(p, { readOnly: true });
  expect(await run(p, { type: "tool", tool: "highlight" })).toBe(false);
  expect((await state(p)).available.tools).toEqual([]);

  await update(p, { readOnly: false, disabledElements: ["save", "search", "rotate", "sidebar"] });
  expect(await run(p, { type: "save" })).toBe(false);
  expect(await run(p, { type: "search", query: "a" })).toBe(false);
  expect(await run(p, { type: "rotate" })).toBe(false);
  expect(await run(p, { type: "panel", panel: "thumbnails", open: true })).toBe(false);
  await update(p, { disabledElements: ["annotations"] });
  expect(await run(p, { type: "annotate", on: true })).toBe(false);
  expect(await run(p, { type: "panel", panel: "comments", open: true })).toBe(false);
});

test("saves and still asks before unsaved changes are lost", async ({ page: p }) => {
  await openBare(p, form);
  const own = await ownButton(p, { type: "save" });
  const download = p.waitForEvent("download");
  await own.click();
  expect((await download).suggestedFilename()).toMatch(/\.pdf$/);

  await nameField(p).fill("Changed");
  await nameField(p).blur();
  await p.locator("#file-picker").setInputFiles(sample);
  const question = p.getByRole("dialog");
  await expect(question).toBeVisible();
  await expect(visibleBars(p)).toHaveCount(0);
  const saved = p.waitForEvent("download");
  await question.getByRole("button", { name: "Save PDF" }).click();
  await saved;
});

test("leaves the find key to the app and keeps the other keys", async ({ page: p }) => {
  await openBare(p, sample);
  await p.evaluate(() => {
    addEventListener("keydown", (e) => {
      if (e.key !== "f") return;
      Object.assign(window, { findTaken: e.defaultPrevented });
      e.preventDefault();
    });
  });
  await p.locator(".viewport").focus();
  await p.keyboard.press("ControlOrMeta+f");
  await expect(visibleBars(p)).toHaveCount(0);
  expect(await p.evaluate(() => (window as unknown as { findTaken: boolean }).findTaken)).toBe(
    false,
  );
});

test("draws the default screen when nothing is set", async ({ page: p }) => {
  await openFile(p, sample);
  await expect(p.locator(".toolbar")).toBeVisible();
  await expect(p.locator(".viewer-dock")).toBeVisible();
  await expect(p.locator(".sidebar")).toBeVisible();
  await expect(button(p, "Save PDF")).toBeVisible();
  expect(await state(p)).toMatchObject({ openPanels: ["thumbnails"], annotating: false });
});
