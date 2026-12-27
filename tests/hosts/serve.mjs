import { resolve } from "node:path";
import { createServer } from "vite";

const [target, port] = process.argv.slice(2);
const root = resolve("tests/hosts", target);
const server = await createServer({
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
  server: {
    port: Number(port),
    strictPort: true,
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
});
await server.listen();
server.printUrls();
