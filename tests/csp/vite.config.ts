import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { coopCoepHeaders } from "../../apps/demo-isolation";

const policy = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "worker-src 'self'",
  "require-trusted-types-for 'script'",
  "trusted-types lit-html vellum-host vellum-worker",
].join("; ");

export default defineConfig({
  publicDir: fileURLToPath(new URL("../../apps/demo-react/public", import.meta.url)),
  resolve: {
    alias: {
      "@vellum-sdk/ui": fileURLToPath(new URL("../../packages/ui/dist/index.js", import.meta.url)),
    },
  },
  preview: { headers: coopCoepHeaders },
  plugins: [
    {
      name: "viewer-csp",
      configurePreviewServer(server) {
        server.middlewares.use((request, response, next) => {
          // Serve exactly the same build. The comparison page and its workers
          // get the isolation headers but no CSP.
          const baseline =
            request.url === "/?baseline=1" ||
            (request.headers["sec-fetch-dest"] === "worker" &&
              request.headers.referer?.endsWith("/?baseline=1"));
          if (!baseline) response.setHeader("Content-Security-Policy", policy);
          next();
        });
      },
    },
  ],
});
