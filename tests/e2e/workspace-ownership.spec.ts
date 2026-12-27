import { expect, test } from "@playwright/test";
import type { VellumWorkspaceElement } from "../../packages/ui/src/workspace.js";

test("workspace isolates pane errors and preserves the original host event", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const path = "/tests/register-workspace.ts";
    await import(path);
    const host = document.createElement("vellum-workspace") as VellumWorkspaceElement;
    host.splitMode = true;
    document.body.append(host);
  });
  const ws = page.locator("vellum-workspace");
  const result = await ws.evaluate(async (node) => {
    const host = node as VellumWorkspaceElement;
    await host.updateComplete;
    const path = "/tests/register-workspace.ts";
    const { ownWorkspaceListener } = await import(path);
    const delivered: Event[] = [];
    const listener = ownWorkspaceListener(host, (e: Event) => delivered.push(e));
    host.addEventListener("viewer-error", listener);
    const fail = () =>
      new CustomEvent("viewer-error", {
        composed: true,
        bubbles: true,
        detail: { code: "UNKNOWN", message: "fixture" },
      });
    for (const pane of ["primary", "secondary"] as const) {
      const viewer = host.getViewerElement(pane);
      if (!viewer) throw Error("missing pane");
      viewer.dispatchEvent(fail());
    }
    const own = fail();
    host.dispatchEvent(own);
    host.removeEventListener("viewer-error", listener);
    host.dispatchEvent(fail());
    return [delivered.length, delivered[0] === own];
  });
  expect(result).toEqual([1, true]);
});
