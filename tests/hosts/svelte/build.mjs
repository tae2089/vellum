import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { compile } from "svelte/compiler";

mkdirSync("dist", { recursive: true });
writeFileSync(
  "dist/host.js",
  compile(readFileSync("src/host.svelte", "utf8"), {
    filename: "src/host.svelte",
    generate: "client",
  }).js.code,
);
writeFileSync(
  "dist/workspace.js",
  compile(readFileSync("src/workspace.svelte", "utf8"), {
    filename: "src/workspace.svelte",
    generate: "client",
  }).js.code,
);
