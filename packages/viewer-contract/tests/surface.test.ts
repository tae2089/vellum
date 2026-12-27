import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { components } from "../src/index.mjs";

const baseline = readFileSync(
  new URL("../../../docs/viewer-api-baseline.md", import.meta.url),
  "utf8",
);
function names(group: string, kinds: string) {
  const section = baseline.split(`## ${group}\n`)[1].split("\n## ")[0];
  const pattern = new RegExp(`^- (?:${kinds}) \`(?:get )?(\\w+)`, "gm");
  return Array.from(section.matchAll(pattern), (m) => m[1]);
}
describe("public contract against 0.2.0", () => {
  for (const component of components) {
    it(component.name, () => {
      expect(Object.keys(component.properties).sort()).toEqual(
        [...names("Shared", "property|get"), ...names(component.name, "property|get")].sort(),
      );
      expect(Object.keys(component.methods).sort()).toEqual(
        names(component.name, "method|function").sort(),
      );
      const events =
        component.name === "Viewer"
          ? Array.from(
              baseline
                .split("## Viewer 공개 이벤트")[1]
                .split("## 범위")[0]
                .matchAll(/^- `([\w-]+)`/gm),
              (m) => m[1],
            )
          : ["viewer-error", "viewer-diagnostic"];
      expect(Object.keys(component.events).sort()).toEqual(events.sort());
      expect(component.events["viewer-diagnostic"].bubbles).toBe(false);
      expect(component.properties.allowedAdapters.initial).toBeUndefined();
      expect(component.properties.disabledElements.initial).toEqual([]);
      expect(component.properties.trustedTypesPolicy.attribute).toBe(false);
    });
  }
  it("preserves the source ordering and synchronous link cancellation", () => {
    const [viewer] = components;
    expect(viewer.properties.src.phase).toBe("source");
    expect(viewer.methods.loadDocument).toContain("options?: LoadDocumentOptions");
    expect(viewer.events["vellum-external-link"].cancelable).toBe(true);
  });
});
