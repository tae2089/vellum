import type { VellumUiMessages } from "@vellum-sdk/core";
import { html, type TemplateResult } from "lit";
import { focusPage } from "./annotation-keyboard.js";

interface ViewerSignatureProps {
  messages: VellumUiMessages;
  onSignatureApply: (dataUrl: string) => void;
  onSignatureClose: () => void;
}

export function renderViewerSignature(props: ViewerSignatureProps): TemplateResult {
  const apply = (event: CustomEvent<{ dataUrl: string; byKeyboard?: boolean }>) => {
    const root = (event.currentTarget as Element).getRootNode() as ShadowRoot;
    props.onSignatureApply(event.detail.dataUrl);
    // A signature applied with the keyboard is placed with it too.
    if (event.detail.byKeyboard) void focusPage(root);
  };
  return html`<vellum-signature-modal
    .messages=${props.messages}
    @signature-apply=${apply}
    @signature-close=${props.onSignatureClose}
  ></vellum-signature-modal>`;
}
