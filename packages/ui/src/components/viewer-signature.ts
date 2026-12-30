import type { VellumUiMessages } from "@vellum/core";
import { html, type TemplateResult } from "lit";

interface ViewerSignatureProps {
  messages: VellumUiMessages;
  onSignatureApply: (dataUrl: string) => void;
  onSignatureClose: () => void;
}

export function renderViewerSignature(props: ViewerSignatureProps): TemplateResult {
  return html`<vellum-signature-modal
    .messages=${props.messages}
    @signature-apply=${(event: CustomEvent<{ dataUrl: string }>) =>
      props.onSignatureApply(event.detail.dataUrl)}
    @signature-close=${props.onSignatureClose}
  ></vellum-signature-modal>`;
}
