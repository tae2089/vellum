import { createElement, createRef, StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
export function start(Component) {
  const root = createRoot(document.querySelector("main"));
  const ref = createRef();
  const events = [];
  const record = (e) => events.push(e);
  const update = (props) =>
    flushSync(() =>
      root.render(
        createElement(
          StrictMode,
          null,
          createElement(Component, {
            ref,
            onPageChange: record,
            onError: record,
            onExternalLink: (e) => e.preventDefault(),
            ...props,
          }),
        ),
      ),
    );
  update({});
  window.fixture = { getHandle: () => ref.current, update, events, unmount: () => root.unmount() };
}
