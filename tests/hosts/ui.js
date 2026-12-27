export function start(tag) {
  const el = document.createElement(tag);
  el.style.height = "100%";
  document.querySelector("main").append(el);
  const events = [];
  const ctrl = new AbortController();
  const options = { signal: ctrl.signal };
  el.addEventListener(
    tag === "vellum-viewer" ? "page-change" : "viewer-error",
    (e) => {
      if (e.composedPath()[0] === el) events.push(e);
    },
    options,
  );
  el.addEventListener("vellum-external-link", (e) => e.preventDefault(), options);
  Object.assign(el, { getElement: () => el });
  window.fixture = {
    getHandle: () => el,
    events,
    update: ({ src, ...props }) => {
      Object.assign(el, props);
      if (src) void el.loadDocument(src);
    },
    unmount: () => {
      ctrl.abort();
      el.remove();
    },
  };
}
