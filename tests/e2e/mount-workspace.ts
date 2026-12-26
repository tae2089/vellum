import type { Page } from "@playwright/test";
import type { VellumWorkspaceElement } from "../../packages/ui/src/components/vellum-workspace.js";
import { loadDemoComponents } from "./load-demo-components";

export async function mountWorkspace(page: Page, options: { splitMode?: boolean } = {}) {
  await page.goto("/");
  await loadDemoComponents(page, "vellum-workspace");
  await page.evaluate(({ splitMode }) => {
    const root = document.getElementById("root");
    if (!root) throw new Error("Missing demo root");
    const ws = document.createElement("vellum-workspace") as VellumWorkspaceElement;
    ws.style.width = "100vw";
    ws.style.height = "100vh";
    ws.setAttribute("assets-path", "/vellum-assets");
    if (splitMode !== undefined) ws.splitMode = splitMode;
    root.replaceChildren(ws);
  }, options);
  return page.locator("vellum-workspace");
}
