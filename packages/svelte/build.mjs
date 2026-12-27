import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { compile } from "svelte/compiler";

for (const file of readdirSync("src").filter((name) => name.endsWith(".svelte"))) {
  const filename = `src/${file}`;
  const { js } = compile(readFileSync(filename, "utf8"), { filename, generate: "client" });
  writeFileSync(`dist/${file}.js`, js.code);
}
