import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { coopCoepHeaders, workerIsolation } from "../demo-isolation";

export default defineConfig({
  plugins: [react(), workerIsolation],
  server: {
    headers: coopCoepHeaders,
  },
  preview: {
    headers: coopCoepHeaders,
  },
});
