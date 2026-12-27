// Keep workspace registration opt-in for hosts that only import the single viewer.
import "./vellum-viewer.js";

export type { VellumLocale } from "@vellum/core";
export {
  VellumWorkspaceElement,
  WorkspaceState,
  type WorkspaceTab,
} from "./components/vellum-workspace.js";
export type { WorkspaceChange, WorkspaceResetOptions } from "./controllers/workspace-reset.js";
export type { WorkspaceEvents } from "./generated/workspace-api.js";
export type { VellumViewerElement, ViewerTheme } from "./vellum-viewer.js";
