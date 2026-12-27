/// <reference types="vite/client" />
import { VellumViewer } from "@vellum/react";
import React from "react";
import { createRoot } from "react-dom/client";
import { Diagnostics } from "./diagnostics";

const assetsPath = `${(import.meta.env.BASE_URL || "/").replace(/\/$/, "")}/vellum-assets`;

function App() {
  return (
    <div style={{ width: "100vw", height: "100vh" }}>
      <VellumViewer
        assetsPath={assetsPath}
        theme="light"
        onDocumentLoad={() => {
          console.info("[demo-react] Document loaded");
        }}
        onError={() => {
          console.error("[demo-react] Viewer error");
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
