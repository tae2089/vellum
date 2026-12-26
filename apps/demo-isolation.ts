import type { Plugin, ViteDevServer } from "vite";

export const coopCoepHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

// Vite can end conditional requests before applying configured headers, including
// the 304 responses used by WebKit when a new search starts the same worker.
function installIsolation(server: Pick<ViteDevServer, "middlewares">) {
  server.middlewares.use((req, res, next) => {
    // Vite marks the Office Worker's root-relative dynamic import for transformation.
    // The prebuilt public module must go through the same static path as the PDF Worker.
    if ("url" in req && req.url === "/vellum-assets/wasm/vellum_core.mjs?import") {
      req.url = "/vellum-assets/wasm/vellum_core.mjs";
    }
    for (const [name, value] of Object.entries(coopCoepHeaders)) {
      res.setHeader(name, value);
    }
    next();
  });
}

export const workerIsolation: Plugin = {
  name: "vellum-worker-isolation",
  // The demos use the viewer-only entry. Scan the optional sandbox too so
  // opening its first frame cannot trigger a dependency reload in other tabs.
  config: () => ({
    optimizeDeps: {
      entries: ["index.html", "../../packages/ui/dist/components/sandboxed-viewer.js"],
    },
  }),
  configureServer: installIsolation,
  configurePreviewServer: installIsolation,
};
