function makeMockCanvas() {
  const noop = () => {};
  const ctx = {
    canvas: null,
    font: "12px sans-serif",
    fillStyle: "#000",
    strokeStyle: "#000",
    lineWidth: 1,
    globalAlpha: 1,
    textAlign: "left",
    textBaseline: "alphabetic",
    setTransform: noop,
    scale: noop,
    translate: noop,
    rotate: noop,
    save: noop,
    restore: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    rect: noop,
    roundRect: noop,
    arc: noop,
    ellipse: noop,
    bezierCurveTo: noop,
    quadraticCurveTo: noop,
    fill: noop,
    stroke: noop,
    clip: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    fillText: noop,
    strokeText: noop,
    drawImage: noop,
    setLineDash: noop,
    measureText: (t) => ({ width: String(t).length * 7 }),
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
  };
  const canvas = {
    width: 0,
    height: 0,
    style: {},
    getContext: () => ctx,
  };
  ctx.canvas = canvas;
  return canvas;
}

export const mockCanvasMode = {
  measurement: {
    environment: "Node.js with mock Canvas",
    metric: "mockCanvasPage0Ms",
    column: "Mock Canvas p0 (ms)",
    includes: "Adapter layout and drawing calls using UTF-16 length × 7 for text width.",
    excludes: "Font metrics and rasterization, image drawing and canvas compositing.",
  },
  createCanvas: makeMockCanvas,
};

export const browserCanvasMode = {
  measurement: {
    environment: "Headless Chromium with native Canvas 2D",
    metric: "browserCanvasPage0WithReadbackMs",
    column: "Browser Canvas p0 + readback (ms)",
    includes: "Adapter layout, browser font metrics, Canvas 2D drawing and full pixel readback.",
    excludes: "Browser startup, viewer UI and display compositing.",
  },
  createCanvas: () => document.createElement("canvas"),
  completeRender(canvas) {
    canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
  },
};

export function formatOfficeBenchmarkTable({ measurement, results }) {
  return [
    `\n${measurement.environment}`,
    `Included in the Canvas timing. ${measurement.includes}`,
    `Excluded from the Canvas timing. ${measurement.excludes}`,
    "",
    `| Format | Size (KB) | Pages | Load (ms) | ${measurement.column} | Search (ms) | Hits |`,
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...results.map((r) =>
      r.invalidSearch
        ? `| ${r.format} | - | - | - | - | invalid search result | - |`
        : `| ${r.format} | ${r.sizeKb} | ${r.pages} | ${r.loadMs} | ${r[measurement.metric]} | ${r.searchMs} | ${r.searchHits} |`,
    ),
  ].join("\n");
}
