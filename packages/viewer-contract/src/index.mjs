import { viewerEvents, workspaceEvents } from "./events.mjs";
import { viewerMethods, workspaceMethods } from "./methods.mjs";
import { viewerProperties, workspaceProperties } from "./properties.mjs";

export const components = [
  {
    name: "Viewer",
    module: "vellum-viewer",
    tag: "vellum-viewer",
    properties: viewerProperties,
    events: viewerEvents,
    methods: viewerMethods,
    bound: [
      "registerHeaderItem",
      "unregisterHeaderItem",
      "registerCustomPanel",
      "unregisterCustomPanel",
      "toggleCustomPanel",
      "getEngine",
      "syncAnnotations",
      "exportXfdf",
      "importXfdf",
      "saveDocument",
      "extractPages",
      "mergeDocument",
      "applyRedactions",
    ],
  },
  {
    name: "Workspace",
    module: "components/vellum-workspace",
    isolateChildren: true,
    register: ["vellum-viewer"],
    tag: "vellum-workspace",
    properties: workspaceProperties,
    events: workspaceEvents,
    methods: workspaceMethods,
  },
];
