import { VellumViewer } from "@vellum/react";
import React from "react";
import { createRoot } from "react-dom/client";
import { Diagnostics } from "./diagnostics";

function App() {
  return (
    <div style={{ width: "100vw", height: "100vh" }}>
      <VellumViewer
        assetsPath="/vellum-assets"
        theme="light"
        onDocumentLoad={(doc) => {
          console.info("[demo-react] Document loaded:", doc.title, `${doc.pageCount} pages`);
        }}
        onError={(msg) => {
          console.error("[demo-react] Viewer error:", msg);
        }}
      />
    </div>
  );
}

const rootEl = document.getElementById("root");
const showDiagnostics = new URLSearchParams(location.search).get("diagnostics") === "1";
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>{showDiagnostics ? <Diagnostics /> : <App />}</React.StrictMode>,
  );
}
