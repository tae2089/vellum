import { expect, test } from "@playwright/test";

for (const name of ["viewer", "workspace"]) {
  test(`isolated /${name} registers only its dependencies (#2283)`, async ({ page }) => {
    await page.route("**/registration.html", (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
    );
    await page.goto("/registration.html");
    const elements = await page.evaluate(async (entry) => {
      await import(`/tests/register-${entry}.ts`);
      return ["vellum-viewer", "vellum-workspace"].map((tag) => !!customElements.get(tag));
    }, name);
    expect(elements).toEqual([true, name === "workspace"]);
  });
}
