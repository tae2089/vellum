import {
  VellumViewer,
  type VellumViewerHandle,
  type ViewerCommand,
  type ViewerControlState,
} from "@vellum-sdk/react";
import { useRef, useState } from "react";
import "../../own-bar.css";

/** The app's own bar drives the viewer. The viewer draws the document without its default bars. */
export function OwnBar({ assetsPath }: { assetsPath: string }) {
  const viewer = useRef<VellumViewerHandle>(null);
  const [state, setState] = useState<ViewerControlState>();
  const [query, setQuery] = useState("");

  const run = (command: ViewerCommand) => viewer.current?.runCommand(command);
  const cannot = (command: ViewerCommand["type"]) => !state?.available.commands.includes(command);
  const page = state?.page ?? 0;
  const pageCount = state?.pageCount ?? 0;
  const zoom = state?.zoom ?? 1;
  const search = state?.search;
  const comments = state?.openPanels.includes("comments") ?? false;

  return (
    <div className="own-bar-app">
      <div className="own-bar" role="toolbar" aria-label="Document controls">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => viewer.current?.goToPage(page - 1)}
        >
          Back
        </button>
        <output aria-label="Page">
          {page} / {pageCount}
        </output>
        <button
          type="button"
          disabled={page >= pageCount}
          onClick={() => viewer.current?.goToPage(page + 1)}
        >
          Next
        </button>
        <button
          type="button"
          disabled={!pageCount}
          onClick={() => viewer.current?.setZoomAnchored(zoom / 1.25)}
        >
          Smaller
        </button>
        <output aria-label="Zoom">{Math.round(zoom * 100)}%</output>
        <button
          type="button"
          disabled={!pageCount}
          onClick={() => viewer.current?.setZoomAnchored(zoom * 1.25)}
        >
          Larger
        </button>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            // Pressing Enter again on the same words goes to the next match.
            const words = query.trim();
            if (words && words === search?.query && search.total) run({ type: "search-next" });
            else run({ type: "search", query: words });
          }}
        >
          <input
            type="search"
            aria-label="Find in document"
            placeholder="Find"
            value={query}
            disabled={cannot("search")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </form>
        <output aria-label="Matches">
          {search?.current ?? 0} / {search?.total ?? 0}
        </output>
        <button
          type="button"
          aria-pressed={state?.tool === "highlight"}
          disabled={!state?.available.tools.includes("highlight")}
          onClick={() =>
            run({ type: "tool", tool: state?.tool === "highlight" ? "select" : "highlight" })
          }
        >
          Highlight
        </button>
        <button
          type="button"
          aria-pressed={comments}
          disabled={!state?.available.panels.includes("comments")}
          onClick={() => run({ type: "panel", panel: "comments", open: !comments })}
        >
          Comments
        </button>
        <button type="button" disabled={cannot("save")} onClick={() => run({ type: "save" })}>
          Save
        </button>
      </div>
      <VellumViewer
        ref={viewer}
        hideBars
        assetsPath={assetsPath}
        onControlStateChange={(event) => setState(event.detail)}
      />
    </div>
  );
}
