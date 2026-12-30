import { expect, it } from "vitest";
import {
  boundingRectFromPoints,
  normalizeMarkupRect,
} from "../src/controllers/annotation-geometry.js";

it.each([
  [{ x: 0, y: 0 }],
  [{ x: 1, y: 0 }],
  [{ x: 0, y: 1 }],
  [{ x: 1, y: 1 }],
  [
    { x: 1, y: 0 },
    { x: 1, y: 1 },
  ],
  [
    { x: 0, y: 1 },
    { x: 1, y: 1 },
  ],
  [
    { x: 0, y: 0 },
    { x: 0, y: 1 },
  ],
  [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
  ],
])("keeps ink points %j inside their in-page selection bounds (#4100)", (...points) => {
  const bounds = boundingRectFromPoints(points, 0.004);
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(1);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(1);
  for (const point of points) {
    expect(point.x).toBeGreaterThanOrEqual(bounds.x);
    expect(point.y).toBeGreaterThanOrEqual(bounds.y);
    expect(point.x).toBeLessThanOrEqual(bounds.x + bounds.width);
    expect(point.y).toBeLessThanOrEqual(bounds.y + bounds.height);
  }
});

it.each([0, 0.5, 1])("keeps minimum-height line markup around y=%s on the page (#4100)", (y) => {
  const rect = normalizeMarkupRect({ x: 0.2, y, width: 0.3, height: 0 });
  expect(rect).not.toBeNull();
  if (!rect) return;
  expect(rect.y).toBeGreaterThanOrEqual(0);
  expect(rect.y).toBeLessThanOrEqual(y);
  expect(rect.y + rect.height).toBeGreaterThanOrEqual(y);
  expect(rect.y + rect.height).toBeLessThanOrEqual(1);
});
