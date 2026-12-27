import { expect, it } from "vitest";
import {
  implementationTargets,
  validate,
  validateContract,
} from "../../../tools/wrapper-generator/validate.mjs";
import { components } from "../src/index.mjs";

it("resolves every implementation", () => expect(validateContract).not.toThrow());
it("reports the component and invalid entry", () => {
  const [v] = structuredClone(components);
  const targets = implementationTargets();
  expect(() => validate([v, v], targets)).toThrow(/duplicate Viewer/);
  v.properties.src.type = "UnknownSource";
  expect(() => validate([v], targets)).toThrow(/Viewer.src.*UnknownSource/);
  v.properties.src.type = "string";
  v.events["vellum-page-change"] = v.events["page-change"];
  expect(() => validate([v], targets)).toThrow(/duplicate onPageChange/);
  delete v.events["vellum-page-change"];
  targets.get("Viewer").delete("saveDocument");
  expect(() => validate([v], targets)).toThrow(/Viewer.saveDocument.*missing delegate/);
});
