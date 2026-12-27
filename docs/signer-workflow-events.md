# Signer Workflow Panel Event Targeting Contract (#1227)

`<vellum-signer-workflow-panel>` supports swapping its bound `controller` property at runtime to display a different `SignerWorkflowController` instance in the same panel element.

## Guarantees

1. **Epoch-scoped bindings**: Assigning a different `controller` instance (or `null`) immediately increments the panel's internal epoch, unsubscribes from the previous controller, clears `pendingFieldIds`, clears `errorMessage`, and renders the new controller's snapshot.
2. **Stale async isolation**:
   - If `controller` changes while `getDocumentBytes()` is awaiting, the previous operation returns before calling `completeField(...)` on either controller.
   - If `controller` changes while `controller.completeField(...)` (including `pkcs7Hook`) is in flight, its subsequent resolution or rejection does **not** update the new workflow's progress, `pendingFieldIds`, or `errorMessage`.
   - `vellum-signer-field-complete` and `vellum-signer-field-error` are emitted **only** when the initiating controller instance and switch epoch are still active on the panel.
3. **Reattachment**: Assigning a previously detached controller instance back to `panel.controller` starts a new epoch, resubscribes to that controller's current snapshot, and allows subsequent fields to proceed normally. Old in-flight operations from prior attachments remain ignored.
4. **Same-instance reparenting (#250)**: Disconnecting and reconnecting the panel in the DOM without changing `panel.controller` preserves the binding and automatically resubscribes on `connectedCallback()`.

## Host Integration Guidance

- Event payloads keep backward-compatible shapes:
  - `vellum-signer-field-complete`: `detail` is the completed `SignerField`.
  - `vellum-signer-field-error`: `detail` is `{ fieldId: string; message: string }`.
- Because stale events from prior controller bindings are suppressed, synchronously reading `panel.controller` inside a listener attached to the panel always refers to the exact workflow that produced the event.
- If a host intentionally needs background completion notifications for workflows that are no longer displayed, subscribe directly to each `SignerWorkflowController` instance (or mount one panel per workflow).
