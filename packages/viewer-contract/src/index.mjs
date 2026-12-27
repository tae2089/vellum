import { viewerEvents, workspaceEvents } from "./events.mjs";
import { viewerMethods, workspaceMethods } from "./methods.mjs";
import { viewerProperties, workspaceProperties } from "./properties.mjs";

export const components = [
  {
    name: "Viewer",
    tag: "vellum-viewer",
    properties: viewerProperties,
    events: viewerEvents,
    methods: viewerMethods,
  },
  {
    name: "Workspace",
    tag: "vellum-workspace",
    properties: workspaceProperties,
    events: workspaceEvents,
    methods: workspaceMethods,
  },
];
