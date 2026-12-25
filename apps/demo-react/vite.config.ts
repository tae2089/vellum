import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const coopCoepHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

export default defineConfig({
  plugins: [
    react(),
    {
      name: "vellum-worker-isolation",
      configureServer(server) {
        // Vite can end conditional requests before applying server.headers.
        server.middlewares.use((_req, res, next) => {
          for (const [name, value] of Object.entries(coopCoepHeaders)) {
            res.setHeader(name, value);
          }
          next();
        });
      },
    },
  ],
  preview: {
    headers: coopCoepHeaders,
  },
});
