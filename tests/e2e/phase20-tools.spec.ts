import { expect, test } from "@playwright/test";

test("renders and interacts with Phase 20 Diff, Layer, Attachment, and Measurement components", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  await page.goto("/");
  await page.waitForFunction(
    () =>
      Boolean(customElements.get("vellum-diff-viewer")) &&
      Boolean(customElements.get("vellum-layer-panel")) &&
      Boolean(customElements.get("vellum-attachment-panel")) &&
      Boolean(customElements.get("vellum-measurement-layer")),
  );

  await page.evaluate(() => {
    const root = document.getElementById("root");
    if (!root) return;
    root.innerHTML = "";
    root.style.display = "grid";
    root.style.gridTemplateColumns = "1fr 1fr";
    root.style.gridTemplateRows = "1fr 1fr";
    root.style.gap = "12px";
    root.style.padding = "12px";
    root.style.height = "100vh";
    root.style.boxSizing = "border-box";
    root.style.background = "#e2e8f0";

    const events: string[] = [];
    (window as unknown as Record<string, unknown>).__phase20Events = events;

    const diff = document.createElement("vellum-diff-viewer") as HTMLElement & {
      textDiff: unknown;
      visualDiff: unknown;
    };
    diff.setAttribute("before-label", "Contract v1.pdf");
    diff.setAttribute("after-label", "Contract v2.pdf");
    diff.textDiff = {
      pageIndex: 0,
      ops: [
        { kind: "equal", value: "제1조 계약 목적" },
        { kind: "delete", value: "납품 기한: 2026-12-15" },
        { kind: "insert", value: "납품 기한: 2026-12-31" },
      ],
      addedCount: 1,
      removedCount: 1,
      unchangedCount: 1,
      changeRatio: 2 / 3,
    };
    diff.visualDiff = {
      width: 100,
      height: 100,
      changedPixels: 1250,
      totalPixels: 10000,
      changeRatio: 0.125,
      heatmap: new Uint8ClampedArray(4),
    };

    const layers = document.createElement("vellum-layer-panel") as HTMLElement & {
      layers: unknown[];
    };
    layers.layers = [
      { id: "ocg-2", name: "건축 도면 (Base Plan)", visible: true, objNum: 2 },
      { id: "ocg-3", name: "전기 배선 (Electrical)", visible: true, objNum: 3 },
      { id: "ocg-4", name: "검토 주석 (Watermark)", visible: false, objNum: 4 },
    ];
    layers.addEventListener("layer-toggle", (e) => {
      const detail = (e as CustomEvent<{ id: string; visible: boolean }>).detail;
      events.push(`layer:${detail.id}:${detail.visible}`);
    });

    const attachments = document.createElement("vellum-attachment-panel") as HTMLElement & {
      attachments: unknown[];
    };
    attachments.attachments = [
      {
        id: "att-11",
        fileName: "견적서_2026.csv",
        mimeType: "text/csv",
        size: 2048,
        description: "세부 단가 내역서",
        data: new TextEncoder().encode("item,price\nA,1000\n"),
        compressed: false,
      },
      {
        id: "att-12",
        fileName: "spec-notes.txt",
        mimeType: "text/plain",
        size: 512,
        description: "설계 변경 참고사항",
        data: new TextEncoder().encode("Updated spec"),
        compressed: false,
      },
    ];
    attachments.addEventListener("attachment-download", (e) => {
      e.preventDefault();
      const detail = (e as CustomEvent<{ attachment: { fileName: string } }>).detail;
      events.push(`download:${detail.attachment.fileName}`);
    });

    const measure = document.createElement("vellum-measurement-layer") as HTMLElement & {
      width: number;
      height: number;
      scale: { pixelsPerUnit: number; unit: string };
      measurements: unknown[];
    };
    measure.width = 480;
    measure.height = 280;
    measure.scale = { pixelsPerUnit: 10, unit: "mm" };
    measure.measurements = [
      {
        id: "m-dist",
        pageIndex: 0,
        kind: "distance",
        points: [
          { x: 40, y: 60 },
          { x: 240, y: 60 },
        ],
        scale: { pixelsPerUnit: 10, unit: "mm" },
        color: "#2563eb",
      },
      {
        id: "m-area",
        pageIndex: 0,
        kind: "area",
        points: [
          { x: 60, y: 120 },
          { x: 260, y: 120 },
          { x: 260, y: 220 },
          { x: 60, y: 220 },
        ],
        scale: { pixelsPerUnit: 10, unit: "mm" },
        color: "#16a34a",
      },
    ];

    root.append(diff, layers, attachments, measure);
  });

  // 1. Diff Viewer: Side-by-Side -> Overlay toggle
  const diff = page.locator("vellum-diff-viewer");
  await expect(diff.locator('[data-mode="side-by-side"]')).toBeVisible();
  await diff.locator('button[data-diff-mode="overlay"]').click();
  await expect(diff.locator('[data-mode="overlay"]')).toBeVisible();
  await expect(diff.locator(".op-insert")).toContainText("2026-12-31");

  // 2. OCG Layer Panel: toggle checkbox
  const layerPanel = page.locator("vellum-layer-panel");
  await expect(layerPanel.locator(".layer-item")).toHaveCount(3);
  await layerPanel.locator('[data-layer-id="ocg-2"] input[type="checkbox"]').click();

  // 3. Attachment Panel: verify items and trigger download event
  const attPanel = page.locator("vellum-attachment-panel");
  await expect(attPanel.locator(".att-item")).toHaveCount(2);
  await attPanel.locator('[data-attachment-id="att-11"] button[data-action="download"]').click();

  // 4. Measurement Layer: verify scale badge and SVG geometry + labels
  const measureLayer = page.locator("vellum-measurement-layer");
  await expect(measureLayer.locator("[data-scale-badge]")).toContainText("10 px / mm");
  await expect(measureLayer.locator("polyline")).toHaveCount(1);
  await expect(measureLayer.locator("polygon")).toHaveCount(1);
  await expect(measureLayer.locator(".measurement-label").nth(0)).toContainText("20.00 mm");
  await expect(measureLayer.locator(".measurement-label").nth(1)).toContainText("200.00 mm²");

  const recorded = await page.evaluate(
    () => (window as unknown as Record<string, string[]>).__phase20Events,
  );
  expect(recorded).toEqual(["layer:ocg-2:false", "download:견적서_2026.csv"]);
  expect(pageErrors).toEqual([]);
});
