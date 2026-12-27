import { resolve } from "node:path";
import { build, createServer, preview } from "vite";
import { coopCoepHeaders, workerIsolation } from "../../apps/demo-isolation.ts";
import { address, targets } from "./targets.mjs";

const [target, mode = "dev"] = process.argv.slice(2);
if (!targets.includes(target)) throw Error("Unknown demo");
const root = resolve("tests/hosts", target);
const { host, port } = address(target);
const options = {
  host,
  port,
  strictPort: true,
  headers: coopCoepHeaders,
};
const config = {
  plugins: [
    {
      name: workerIsolation.name,
      configureServer: workerIsolation.configureServer,
      configurePreviewServer: workerIsolation.configurePreviewServer,
    },
  ],
  root,
  publicDir: resolve("apps/demo-react/public"),
  resolve: {
    dedupe: [
      "@angular/core",
      "@angular/compiler",
      "@angular/common",
      "@angular/platform-browser",
      "rxjs",
      "react",
      "react-dom",
      "vue",
      "svelte",
    ],
  },
  server: options,
  preview: options,
  build: {
    outDir: "dist/site",
    target: "esnext",
    rollupOptions: { input: [resolve(root, "index.html"), resolve(root, "workspace.html")] },
  },
};
if (mode === "preview") {
  await build(config);
  (await preview(config)).printUrls();
} else {
  const server = await createServer(config);
  await server.listen();
  server.printUrls();
}
