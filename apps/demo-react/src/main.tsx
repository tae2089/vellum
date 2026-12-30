/// <reference types="vite/client" />
import { VellumViewer } from "@vellum-sdk/react";
import React from "react";
import { createRoot } from "react-dom/client";
import { Diagnostics } from "./diagnostics";
import { OwnBar } from "./own-bar";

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
const params = new URLSearchParams(location.search);

function Demo() {
  if (params.get("diagnostics") === "1") return <Diagnostics />;
  if (params.get("own-bar") === "1") return <OwnBar assetsPath={assetsPath} />;
  return <App />;
}

if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <Demo />
    </React.StrictMode>,
  );
}
