import { VellumViewer } from "@vellum/vue";
import { createApp, h } from "vue";
import { Diagnostics } from "./diagnostics";

const App = {
  render() {
    return h(
      "div",
      { style: { width: "100vw", height: "100vh" } },
      h(VellumViewer, {
        assetsPath: "/vellum-assets",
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
