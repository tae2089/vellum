import { components } from "../../packages/viewer-contract/src/index.mjs";
import { binding } from "./binding.mjs";
import { renderFiles, syncFiles } from "./files.mjs";
import { litApi, litEntry, litProperties } from "./lit.mjs";
import { examples, reference } from "./reference.mjs";
import { validateContract } from "./validate.mjs";
import { wrappers } from "./wrappers.mjs";

validateContract();
const outputs = {
  "docs/viewer-reference.md": reference(components),
  "tests/contract/generated/examples.ts": examples(components),
  ...Object.assign({}, ...components.map(wrappers)),
  ...Object.fromEntries(
    components.map((c) => [`packages/ui/src/${c.name.toLowerCase()}.ts`, litEntry(c)]),
  ),
  ...Object.fromEntries(
    components.map((c) => [`packages/ui/src/generated/${c.name.toLowerCase()}-api.ts`, litApi(c)]),
  ),
  "packages/ui/src/generated/properties.ts": litProperties(components),
  "tests/contract/generated/binding.ts": binding(components[0]),
  "packages/viewer-contract/generated/components.ts": `export const surfaces = ${JSON.stringify(components.map((c) => ({ name: c.name, tag: c.tag, properties: Object.keys(c.properties), methods: Object.keys(c.methods), events: Object.keys(c.events) })))} as const;`,
};
syncFiles(process.cwd(), renderFiles(outputs), process.argv.includes("--check"));
