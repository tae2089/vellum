import { expect, test } from "@playwright/test";

test("generated bindings keep raw event identity and detach (#2279)", async ({ page }) => {
  await page.goto("/");
  await page.locator("vellum-viewer").waitFor();
  const result = await page.evaluate(
    async (bytes) => {
      const path = "/tests/generated-binding.ts";
      const { bind } = await import(path);
      const el = document.querySelector("vellum-viewer");
      if (!el) throw Error("viewer missing");
      await el.loadDocument(new Uint8Array(bytes));
      let original: Event | undefined;
      el.addEventListener("page-change", (e) => {
        original = e;
      });
      const received: CustomEvent<{ page: number }>[] = [];
      const api = bind(el, {
        readOnly: true,
        onPageChange: (e: CustomEvent<{ page: number }>) => received.push(e),
      });
      api.goToPage(2);
      const same = received[0] === original;
      api.dispose();
      api.goToPage(1);
      return [el.readOnly, same, received.map((e) => e.detail.page)];
    },
    Array.from((await import("node:fs")).readFileSync("tests/fixtures/korean-sample.pdf")),
  );
  expect(result).toEqual([true, true, [2]]);
});
