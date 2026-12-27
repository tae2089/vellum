import { components } from "../../packages/viewer-contract/src/index.mjs";
import { angular } from "./angular.mjs";
import { binding } from "./binding.mjs";
import { renderFiles, syncFiles } from "./files.mjs";
import { react } from "./framework.mjs";
import { litApi, litEntry, litProperties } from "./lit.mjs";
import { svelte } from "./svelte.mjs";
import { validateContract } from "./validate.mjs";
import { vue } from "./vue.mjs";

validateContract();
const outputs = {
  ...svelte(components[0]),
  ...angular(components[0]),
  ...vue(components[0]),
  ...vue(components[1]),
  "packages/react/src/workspace.ts": react(components[1]),
  "packages/react/src/index.ts": react(components[0]),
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
