import { getMessages } from "@vellum-sdk/core";
import { expect, it } from "vitest";
import { AnnotationController } from "../src/controllers/annotation-controller.js";

it.each([
  ["en", "50.1% across, 50% down", "100% across, 50% down", "Page edge"],
  ["ko", "가로 50.1%, 세로 50%", "가로 100%, 세로 50%", "페이지 경계"],
] as const)("reports a step and an edge in %s", (locale, first, end, edge) => {
  const { cursor } = new AnnotationController();
  const width = 2000;
  const page = { width, height: 600 };
  const status = () => cursor.status(getMessages(locale).ui, locale);

  cursor.setPosition(0, { x: 0.501, y: 0.5 }, page);
  expect(status()).toBe(first);
  cursor.setPosition(0, { x: 0.5035, y: 0.5 }, page);
  expect(status()).not.toBe(first);

  cursor.setPosition(0, { x: 0.99999, y: 0.5 }, page);
  expect(status()).not.toBe(end);
  cursor.setPosition(0, { x: 1, y: 0.5 }, page);
  expect(status()).toBe(end);
  cursor.tell("edge");
  expect(status()).toBe(edge);
});

it("adjusts each axis to the page size", () => {
  const { cursor } = new AnnotationController();
  const page = { width: 400, height: 100_000 };
  const { ui } = getMessages("en");
  cursor.setPosition(0, { x: 0.5, y: 0.5 }, page);
  expect(cursor.status(ui, "en")).toBe("50% across, 50% down");
  cursor.setPosition(0, { x: 0.5, y: 0.50005 }, page);
  expect(cursor.status(ui, "en")).toBe("50% across, 50.005% down");
});
