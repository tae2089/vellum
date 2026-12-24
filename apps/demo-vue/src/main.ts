import { VellumViewer } from "@vellum/vue";
import { createApp, h } from "vue";

const App = {
  render() {
    return h(
      "div",
      { style: { width: "100vw", height: "100vh" } },
      h(VellumViewer, {
        assetsPath: "/vellum-assets",
        theme: "light",
        onDocumentLoad: (doc: { title: string; pageCount: number }) => {
          console.info("[demo-vue] Document loaded:", doc.title, `${doc.pageCount} pages`);
        },
        onError: (msg: string) => {
          console.error("[demo-vue] Viewer error:", msg);
        },
      }),
    );
  },
};

createApp(App).mount("#app");
