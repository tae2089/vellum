import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";
import { coopCoepHeaders, workerIsolation } from "../demo-isolation";

export default defineConfig({
  plugins: [
    vue({
      template: {
        compilerOptions: {
          isCustomElement: (tag) => tag === "vellum-viewer",
        },
      },
    }),
    workerIsolation,
  ],
  server: {
    headers: coopCoepHeaders,
  },
  preview: {
    headers: coopCoepHeaders,
  },
});
