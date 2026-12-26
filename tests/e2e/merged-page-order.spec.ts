import path from "node:path";
import { expect, test } from "@playwright/test";

const url = `/@fs/${path.resolve("tests/e2e/page-merge-scenario.ts").replaceAll(path.sep, "/")}`;
const matches = [1, 2, 3, 4, 5].map((page) => ({ page, status: "match" }));
const expected = {
  aThenB: matches,
  bThenA: matches,
  swapped: [...matches.slice(0, 3), { page: 4, status: "order" }, { page: 5, status: "order" }],
  replaced: [
    ...matches.slice(0, 4),
    { page: 5, status: "duplicate" },
    { page: 5, status: "missing" },
  ],
};

for (const scenario of ["aThenB", "bThenA", "swapped", "replaced"] as const) {
  test(`reopens and checks merged pages in a fresh viewer · ${scenario} (#1168)`, async ({
    page,
  }) => {
    await page.goto("/");
    const result = await page.evaluate(
      async ({ url, scenario }) => {
        const { checkMergedPages }: typeof import("./page-merge-scenario.js") = await import(url);
        return checkMergedPages(scenario);
      },
      { url, scenario },
    );
    expect(result).toEqual(expected[scenario]);
  });
}
