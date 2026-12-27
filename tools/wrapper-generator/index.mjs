import { components } from "../../packages/viewer-contract/src/index.mjs";
import { binding } from "./binding.mjs";
import { renderFiles, syncFiles } from "./files.mjs";
import { litProperties } from "./lit.mjs";
import { validateContract } from "./validate.mjs";

validateContract();
const outputs = {
  "packages/ui/src/generated/properties.ts": litProperties(components),
  "tests/contract/generated/binding.ts": binding(components[0]),
  "packages/viewer-contract/generated/components.ts": `export const surfaces = ${JSON.stringify(components.map((c) => ({ name: c.name, tag: c.tag, properties: Object.keys(c.properties), methods: Object.keys(c.methods), events: Object.keys(c.events) })))} as const;`,
};
syncFiles(process.cwd(), renderFiles(outputs), process.argv.includes("--check"));
