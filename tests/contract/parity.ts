// These assertions consume distribution declarations, independently of the emitters.

import type * as A from "../../packages/angular/dist/index.js";
import type * as Aw from "../../packages/angular/dist/workspace.js";
import type * as R from "../../packages/react/dist/index.js";
import type * as Rw from "../../packages/react/dist/workspace.js";
import type * as S from "../../packages/svelte/dist/index.js";
import type * as Sw from "../../packages/svelte/dist/workspace.js";
import type {
  DocumentSource,
  VellumViewerElement as Viewer,
  ViewerEvents,
} from "../../packages/ui/dist/viewer.js";
import type {
  VellumWorkspaceElement as Workspace,
  WorkspaceEvents,
} from "../../packages/ui/dist/workspace.js";
import type { surfaces } from "../../packages/viewer-contract/generated/components.js";
import type * as V from "../../packages/vue/dist/index.js";
import type * as Vw from "../../packages/vue/dist/workspace.js";

type Spec = typeof surfaces;
type Methods<T, I extends 0 | 1> = Pick<T, Spec[I]["methods"][number] & keyof T>;
type Options<T, I extends 0 | 1> = {
  [K in Spec[I]["properties"][number]]?: K extends "src"
    ? DocumentSource
    : K extends "disabledElements"
      ? readonly string[]
      : T[K & keyof T];
};
type Equal<X, Y> = [X, Y] extends [Y, X] ? true : false;
type Assert<T extends true> = T;
type Events = {
  onPageChange?: (e: ViewerEvents["page-change"]) => void;
  onDocumentLoad?: (e: ViewerEvents["document-load"]) => void;
  onDocumentClose?: (e: ViewerEvents["document-close"]) => void;
  onError?: (e: ViewerEvents["viewer-error"]) => void;
  onDiagnostic?: (e: ViewerEvents["viewer-diagnostic"]) => void;
  onExternalLink?: (e: ViewerEvents["vellum-external-link"]) => void;
  onPdfSave?: (e: ViewerEvents["vellum-pdf-save"]) => void;
  onXfdfExport?: (e: ViewerEvents["vellum-xfdf-export"]) => void;
  onPrintResult?: (e: ViewerEvents["vellum-print-result"]) => void;
  onControlStateChange?: (e: ViewerEvents["control-state-change"]) => void;
  onMaskAuthorsChange?: (e: ViewerEvents["mask-authors-change"]) => void;
  onMaskFormValuesChange?: (e: ViewerEvents["mask-form-values-change"]) => void;
};
type WorkspaceCallbacks = {
  onError?: (e: WorkspaceEvents["viewer-error"]) => void;
  onDiagnostic?: (e: WorkspaceEvents["viewer-diagnostic"]) => void;
};
type FromOutputs<T> = {
  [K in keyof T as K extends string
    ? T[K] extends { emit: (...args: infer _P) => unknown }
      ? `on${Capitalize<K>}`
      : never
    : never]?: T[K] extends { emit: (e?: infer E) => void } ? (e: E) => void : never;
};
type Match<X, Y> = Equal<keyof X, keyof Y> extends true ? Equal<X, Y> : false;
type Expected = Methods<Viewer, 0>;
type Tabs = Methods<Workspace, 1>;
type Bound<T> = Pick<T, Exclude<keyof T, "element" | "getElement">>;
type Inputs = Options<Viewer, 0>;
type WsInputs = Options<Workspace, 1>;
export type Verify = [
  Assert<Equal<keyof Expected, Spec[0]["methods"][number]>>,
  Assert<Equal<keyof Tabs, Spec[1]["methods"][number]>>,
  Assert<Equal<keyof ViewerEvents, Spec[0]["events"][number]>>,
  Assert<Equal<keyof WorkspaceEvents, Spec[1]["events"][number]>>,
  Assert<Match<Expected, Bound<R.VellumViewerHandle>>>,
  Assert<Match<Expected, Bound<V.VellumViewerHandle>>>,
  Assert<Match<Expected, Pick<A.VellumViewer, keyof Expected>>>,
  Assert<Match<Expected, Bound<S.VellumViewerHandle>>>,
  Assert<Match<Tabs, Bound<Rw.VellumWorkspaceHandle>>>,
  Assert<Match<Tabs, Bound<Vw.VellumWorkspaceHandle>>>,
  Assert<Match<Tabs, Pick<Aw.VellumWorkspace, keyof Tabs>>>,
  Assert<Match<Tabs, Bound<Sw.VellumWorkspaceHandle>>>,
  Assert<Match<Inputs, R.Inputs>>,
  Assert<Match<Inputs, V.Inputs>>,
  Assert<Match<Inputs, Pick<A.VellumViewer, keyof Inputs>>>,
  Assert<Match<Inputs, S.Inputs>>,
  Assert<Match<WsInputs, Rw.Inputs>>,
  Assert<Match<WsInputs, Vw.Inputs>>,
  Assert<Match<WsInputs, Pick<Aw.VellumWorkspace, keyof WsInputs>>>,
  Assert<Match<WsInputs, Sw.Inputs>>,
  Assert<Match<Events, R.Callbacks>>,
  Assert<Match<Events, V.Callbacks>>,
  Assert<Match<Events, FromOutputs<A.VellumViewer>>>,
  Assert<Match<Events, S.Callbacks>>,
  Assert<Match<WorkspaceCallbacks, Rw.Callbacks>>,
  Assert<Match<WorkspaceCallbacks, Vw.Callbacks>>,
  Assert<Match<WorkspaceCallbacks, FromOutputs<Aw.VellumWorkspace>>>,
  Assert<Match<WorkspaceCallbacks, Sw.Callbacks>>,
];
// @ts-expect-error A missing public method must break equality.
export type Missing = Assert<Match<Expected, Omit<Bound<R.VellumViewerHandle>, "goToPage">>>;
export type Wrong = Assert<
  // @ts-expect-error A numeric page is not an event.
  Match<Events, Omit<V.Callbacks, "onPageChange"> & { onPageChange?: (page: number) => void }>
>;
