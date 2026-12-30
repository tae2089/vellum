# Host Integration Recipes

Detailed integration patterns, security defaults, and host-controlled options for Vellum viewers and workspaces. See the [component API reference](./viewer-reference.md) for the full list of properties, methods, and events.

## Security Defaults & Recommended Options

- **Signature verification policy & error handling (`#902`, `#987`, `#1277`, `#1636`)**: By default, when no `revocationProvider` is injected, revocation status is displayed as `not_checked` ("폐기 여부 미확인"). Pass `requireRevocationCheck`, `minRsaKeyBits` (default `2048`), and `minEcKeyBits` (default `256`) consistently on `VellumEngine`, `engine.verifySignatures(...)`, `<vellum-viewer>` (`require-revocation-check`, `min-rsa-key-bits`, `min-ec-key-bits`), `@vellum-sdk/react`, and `@vellum-sdk/vue`. Partial options preserve engine-configured `trustedRootFingerprints` unless explicitly overridden (including explicit `[]`). Signatures whose policy compliance cannot be confirmed (unconfirmed revocation when required, weak or missing/invalid key bits, or invalid dates/numbers) are never summarized as verified. Verification failures surface as a distinct `verification_failed` state in Korean and English (separate from no-signature/empty state), and one failing signature does not block displaying sibling signatures.
- **PDF permissions (`#988`)**: Encrypted PDF permission flags (`print`, `copy`, `modify`, `annotate`) and `openedWithOwnerPassword` are exposed via `getDocumentPermissionSummary()`. `EngineOptions.respectPermissions` defaults to `false`; enabling it disables restricted UI actions as an advisory hint (not DRM enforcement).
- **Fuzzing & property tests (`#1017`)**: See [`docs/FUZZING.md`](./FUZZING.md).

## Workspace Options

Import `@vellum-sdk/ui/workspace` to register both elements. Use the named `VellumWorkspace` component from `@vellum-sdk/react/workspace`, `@vellum-sdk/vue/workspace`, `@vellum-sdk/angular/workspace` or `@vellum-sdk/svelte/workspace` in a framework. Each wrapper exposes `getElement()` through its component ref.

Both panes inherit the workspace's viewer options before opening a tab, including when the secondary pane is recreated. The document size limit applies to each load and the memory budget to each pane. Replace arrays when updating options. After changing workspace properties, await `workspace.updateComplete` before calling a child viewer directly.

```ts
import "@vellum-sdk/ui/workspace";

const workspace = document.createElement("vellum-workspace");
workspace.readOnly = true;
workspace.maxDocumentBytes = 32 * 1024 * 1024;
workspace.disabledElements = ["save", "print"];
workspace.disableContextMenu = true;
workspace.allowedAdapters = ["pdf-wasm"];
workspace.splitMode = true;
document.body.append(workspace);
workspace.addTab("Report", "/sample.pdf");
```

Use `disabledElements` (`disabled-elements` in HTML) to hide toolbar actions. The host still controls file access and authorization.

## External PDF Links

Set `allowedLinkDomains` on a viewer or workspace, including the React and Vue wrappers. Use hostnames such as `["example.com", "docs.example.org"]`, or `allowed-link-domains="example.com,docs.example.org"` in HTML. The workspace applies the list to both panes. Replace it to update links on the open document without reloading.

- Omitting the option, passing `[]` or setting an empty attribute leaves the domain filter off. The scheme check still applies.
- A nonempty list limits HTTP and HTTPS links to those hosts and their subdomains, ignoring case. The viewer removes disallowed clickable areas. The underlying PDF text stays visible. Links inside the document and `mailto:` or `tel:` links are unaffected.
- Listen for `vellum-external-link` and call `event.preventDefault()` to cancel an allowed external navigation. The event includes the original URI and zero-based page index. The filter governs the viewer's link controls. The PDF and the original links returned by the SDK remain unchanged.

## Resetting a Workspace on Account Change

Call `await workspace.resetWorkspace()` before changing accounts. A result of `true` means both viewers, all tabs and in-memory restoration data have been replaced with one blank tab. Reacquire viewer references with `workspace.getViewerElement()`. Files and host storage stay intact.

When `workspace.hasUnsavedChanges()` is true, the default reset returns `false`. Ask the user whether to save, discard or cancel. Only change accounts after a successful reset.

```ts
const cleared = await workspace.resetWorkspace({
  async save(changes) {
    // Persist each source and its annotations together. Two panes can share a tab ID.
    await host.saveAll(changes);
    return true;
  },
});
if (cleared) host.switchAccount();
```

The host receives `WorkspaceChange` entries with `tabId`, `title`, `pane` (primary, secondary or inactive), `source` and `annotations`. Keep both pane versions when they diverge. A declined or failed save, a pending edit, or a change during saving leaves the workspace open and returns `false`. Retry after pending work settles. Use `await workspace.resetWorkspace({ discardChanges: true })` only after explicit confirmation. Cancellation requires no call.

## Viewer Options

Use these properties on `<vellum-viewer>` or pass the same names as wrapper inputs. Supply lists as arrays in JavaScript and comma-separated values in HTML attributes. Replace an array to change it. Set options before assigning `src` or calling `loadDocument()`.

| Property and HTML attribute                             | When it applies       | Behavior when omitted and when set                                                                                                                                                                                                                     |
| ------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `trustedRootFingerprints` · `trusted-root-fingerprints` | Next successful load  | No extra root certificates by default. Supply the trusted root CA SHA-256 fingerprints used for the loaded document's signature checks.                                                                                                                |
| `allowedAssetOrigins` · `allowed-asset-origins`         | Next load             | PDF and HWP runtime assets use the host origin by default. List additional HTTPS origins explicitly. An empty list adds none.                                                                                                                          |
| `allowedAdapters` · `allowed-adapters`                  | Next load             | Omit to keep all registered formats. An empty list allows none. For example, `["pdf-wasm", "email"]` allows PDF and email. Register a custom adapter while its ID is allowed.                                                                          |
| `hideAddressHeaders` · `hide-address-headers`           | Next email load       | Hide From, To, Cc, Bcc and Reply-To in display, page text and search. When off, respect the registered adapter’s default (visible for built-in email). The subject, body and original file may still contain addresses.                                |
| `restrictToOwnAuthor` · `restrict-to-own-author`        | Current viewer update | Off by default. Limit annotation deletion and status changes to `currentUser`. Block mixed-author redactions, undo, redo and XFDF import while restricted. `readOnly` takes priority. The host still handles authentication and authorization on save. |
| `memoryBudgetBytes` · `memory-budget-bytes`             | Current viewer update | The page canvas cache keeps the existing 14-page default. A positive byte limit also evicts least recently used off-screen canvases. The estimate uses pixel width × height × 4. Visible pages can exceed the budget until they leave the viewport.    |

```tsx
<VellumViewer
  allowedAdapters={["pdf-wasm", "email"]}
  currentUser="reviewer"
  restrictToOwnAuthor
  hideAddressHeaders
  memoryBudgetBytes={64 * 1024 * 1024}
/>;
```

## Your Own Controls (`hideBars`)

Set `hideBars` (`hide-bars` in HTML) to show only the document and draw the controls in your app. The viewer then hides its toolbar, floating controls, annotation bars and panels. Dialogs that protect the document, errors, load progress, screen-reader notices and the actions on a selected annotation stay.

```tsx
const viewer = useRef<VellumViewerHandle>(null);
const [state, setState] = useState<ViewerControlState>();

<button onClick={() => viewer.current?.goToPage((state?.page ?? 1) + 1)}>Next</button>
<button onClick={() => viewer.current?.runCommand({ type: "save" })}>Save</button>
<VellumViewer ref={viewer} hideBars onControlStateChange={(e) => setState(e.detail)} />;
```

- `runCommand(command)` runs `fit`, `view-mode`, `rotate`, `search`, `search-next`, `search-previous`, `annotate`, `tool`, `panel` or `save`. It returns `false` when the document, its permissions, `readOnly` or `disabledElements` do not allow the command. `true` means that the command started: a save can still ask a question or fail with `viewer-error`. Move between pages with `goToPage()` and zoom with `setZoomAnchored()`.
- `getControlState()` returns the page, zoom, search, tool, open panels and what is `available` now. The `control-state-change` event carries the same object each time it changes.
- `panel` opens the viewer's own panel beside the page. Closing it returns the focus to your button.
- Ctrl/Cmd+F is left to your app. Undo, redo, delete and Escape keep working. Apply redaction marks with `applyRedactions()`, which asks no question, so ask first.
- The sheet tabs of a spreadsheet are hidden too. Use `goToPage()` to change the sheet.

Run the React demo with `?own-bar=1` for a complete bar. Its code is in [`apps/demo-react/src/own-bar.tsx`](../apps/demo-react/src/own-bar.tsx).

## Local Diagnostic Summaries

Subscribe on a single viewer with `viewer.addEventListener("viewer-diagnostic", handleSummary)`, React's `onDiagnostic` or Vue’s `@diagnostic`. The DOM event stays on that viewer. All wrappers receive the original CustomEvent. Its `detail` provides a `VellumDiagnosticSummary` containing just `code`, the SDK's default localized `message` and `locale` (`ko` or `en`). Unrecognized errors use `UNKNOWN`. The existing `viewer-error`, `onError` and `@error` paths expose the original message in `event.detail.message`, which may include document data.

Add `?diagnostics=1` to either demo URL to try two independent viewers. Open an empty file to trigger a summary. The examples keep the latest summary and count in local component state and do not send diagnostics anywhere.

## Check a Batch of Bates Numbers Before Stamping

```ts
import { findDuplicateBatesNumbers } from "@vellum-sdk/core";

const duplicates = findDuplicateBatesNumbers([
  { pageCount: 3, options: { prefix: "ST-", startNumber: 7, digits: 3 } },
  { pageCount: 2, options: { prefix: "ST-", startNumber: 9, digits: 3 } },
]);
// ST-009 occurs on document 1, page 3 and document 2, page 1.
```

Compare plans before calling `applyHeadersFootersAndBates`. The check uses the exact formatted labels in `batesLabels`, including padding, prefix and suffix. It returns `[]` for no duplicates. Each group includes every occurrence as `{ documentNumber, pageNumber }` in one-based input order. Unnumbered documents keep their position. A plain header or footer only adds a number when it contains `{bates}` or a numbering option is set.

Pass a page count from 0 to 10,000 per document. Invalid counts raise `PAGE_OPERATION_FAILED`. No PDF bytes or filenames are needed. This check does not reassign numbers, change files, inspect existing printed labels or account for missing font glyphs.
