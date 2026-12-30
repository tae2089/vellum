/// <reference types="vite/client" />
import { VellumViewer } from "@vellum-sdk/vue";
import { createApp, h } from "vue";
import { Diagnostics } from "./diagnostics";

const assetsPath = `${(import.meta.env.BASE_URL || "/").replace(/\/$/, "")}/vellum-assets`;

const App = {
  render() {
    return h(
      "div",
      { style: { width: "100vw", height: "100vh" } },
      h(VellumViewer, {
        assetsPath,
        theme: "light",
        onDocumentLoad: () => {
          console.info("[demo-vue] Document loaded");
        },
        onError: () => {
          console.error("[demo-vue] Viewer error");
        },
      }),
    );
  },
};

const showDiagnostics = new URLSearchParams(location.search).get("diagnostics") === "1";
createApp(showDiagnostics ? Diagnostics : App).mount("#app");
