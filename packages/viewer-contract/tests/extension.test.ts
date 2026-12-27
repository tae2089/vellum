import { readdirSync } from "node:fs";
import { expect, it } from "vitest";
import manifest from "../../../tools/wrapper-generator/outputs.json";
import { wrappers } from "../../../tools/wrapper-generator/wrappers.mjs";
import { components } from "../src/index.mjs";

for (const name of ["react", "vue", "angular", "svelte"]) {
  it(`owns every ${name} wrapper source and supports new components`, () => {
    const dir = `packages/${name}/src/`;
    expect(
      readdirSync(dir)
        .map((file) => dir + file)
        .sort(),
    ).toEqual(manifest.filter((path) => path.startsWith(dir)));
    const files = wrappers({
      ...components[0],
      name: "Preview",
      tag: "vellum-preview",
      properties: { caption: { type: "string", phase: "options", initial: "" } },
      methods: { focusPage: "()=>void" },
      events: { "preview-ready": { detail: "string" } },
    });
    const output = Object.entries(files)
      .filter(([path]) => path.startsWith(dir))
      .map(([, body]) => body)
      .join("\n");
    for (const token of ["vellum-preview", "focusPage", "onPreviewReady", "caption"])
      expect(output).toContain(token);
    expect(output).not.toContain("goToPage");
  });
}
