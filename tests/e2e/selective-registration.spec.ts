import { expect, test } from "@playwright/test";

for (const name of ["viewer", "workspace"]) {
  test(`isolated /${name} registers only its dependencies (#2283)`, async ({ page }) => {
    await page.route("**/registration.html", (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }),
    );
    await page.goto("/registration.html");
    const elements = await page.evaluate(async (entry) => {
      await import(`/tests/register-${entry}.ts`);
      const viewer = customElements.get("vellum-viewer");
      const workspace = customElements.get("vellum-workspace");
      const other = entry === "viewer" ? "workspace" : "viewer";
      await import(`/tests/register-${other}.ts`);
      return [
        !!viewer,
        !!workspace,
        viewer === customElements.get("vellum-viewer"),
        !!customElements.get("vellum-workspace"),
      ];
    }, name);
    expect(elements).toEqual([true, name === "workspace", true, true]);
  });
}
