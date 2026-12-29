const BOUND_CANVASES = new WeakSet<HTMLCanvasElement>();
const KEY_ORBIT_DELTAS = new Map<string, readonly [number, number, number]>([
  ["ArrowLeft", [-0.15, 0, 1]],
  ["ArrowRight", [0.15, 0, 1]],
  ["ArrowUp", [0, -0.15, 1]],
  ["ArrowDown", [0, 0.15, 1]],
  ["+", [0, 0, 1.15]],
  ["=", [0, 0, 1.15]],
  ["-", [0, 0, 1 / 1.15]],
]);

/** Attaches pointer drag and arrow/zoom keyboard orbit controls once per canvas element. */
export function bindModel3dOrbitControls(
  canvas: HTMLCanvasElement,
  getOrbit: () => { yaw: number; pitch: number; zoom: number },
  setOrbit: (yaw: number, pitch: number, zoom: number) => void,
): void {
  if (BOUND_CANVASES.has(canvas) || typeof canvas.addEventListener !== "function") return;
  BOUND_CANVASES.add(canvas);
  canvas.tabIndex = 0;
  canvas.style.cursor = "grab";
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  canvas.addEventListener("pointerdown", (e) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.style.cursor = "grabbing";
    canvas.focus?.();
    canvas.setPointerCapture?.(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    const cur = getOrbit();
    setOrbit(cur.yaw + dx * 0.01, cur.pitch + dy * 0.01, cur.zoom);
  });
  const endDrag = () => {
    dragging = false;
    canvas.style.cursor = "grab";
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("keydown", (e) => {
    const delta = KEY_ORBIT_DELTAS.get(e.key);
    if (!delta) return;
    e.preventDefault();
    const cur = getOrbit();
    setOrbit(cur.yaw + delta[0], cur.pitch + delta[1], cur.zoom * delta[2]);
  });
}
