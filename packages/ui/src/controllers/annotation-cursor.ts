import {
  type AnnotationPoint,
  canCreateAnnotation,
  type VellumLocale,
  type VellumUiMessages,
} from "@vellum-sdk/core";
import type { AnnotationController } from "./annotation-controller.js";

/** Stands for the keyboard where a draft names its pointer. Browsers never give a negative id. */
export const KEYBOARD_POINTER = -1;
export const CURSOR_STEP_PX = 5;

export type AnnotationPlacement = (id: string) => void;

type CursorNews = "at" | "edge" | "started" | "tooSmall" | "cancelled" | "placed";

function fractionDigits(length: number): number {
  if (!length) return 0;
  // A normal step must span at least two display increments to keep 0 and 100
  // reserved for the page edges even after rounding interior positions.
  const stepPercent = (CURSOR_STEP_PX / length) * 100;
  return Math.max(0, Math.ceil(Math.log10(2 / stepPercent)));
}

function formatPosition(value: number, digits: number, locale: VellumLocale): string {
  const increment = 10 ** -digits;
  const percent =
    value > 0 && value < 1
      ? Math.max(increment, Math.min(value * 100, 100 - increment))
      : value * 100;
  return percent.toLocaleString(locale, { maximumFractionDigits: digits });
}

/** The point on a page where the keyboard places an annotation. */
export class AnnotationCursor {
  /** `point` is on the page as it is seen, from 0 to 1. */
  at: { pageIndex: number; point: AnnotationPoint } | null = null;
  private news: CursorNews | null = null;
  private placementEpoch = 0;
  private digits = { x: 0, y: 0 };
  /** Grows with every piece of news, so the same words twice are still announced twice. */
  newsCount = 0;

  constructor(private readonly annotations: AnnotationController) {}

  get allowed(): boolean {
    return canCreateAnnotation(this.annotations.permissions);
  }

  tell(news: CursorNews): void {
    this.cancelPlacement();
    this.news = news;
    this.newsCount += 1;
  }

  setPosition(
    pageIndex: number,
    point: AnnotationPoint,
    size: { width: number; height: number },
  ): void {
    this.at = { pageIndex, point };
    this.digits = { x: fractionDigits(size.width), y: fractionDigits(size.height) };
    this.tell("at");
  }

  /** Only the latest keyboard gesture may announce its own successful addition. */
  placing(): AnnotationPlacement {
    const epoch = ++this.placementEpoch;
    this.news = null;
    return (id) => {
      if (id && epoch === this.placementEpoch) this.tell("placed");
    };
  }

  cancelPlacement(): void {
    this.placementEpoch += 1;
  }

  hide(): void {
    this.cancelPlacement();
    this.at = null;
    this.news = null;
  }

  /** Whether the open shape would be kept if it were finished now. */
  canFinish(): boolean {
    const { draft } = this.annotations;
    const mark = this.annotations.finishDraft();
    this.annotations.draft = draft;
    return mark !== null;
  }

  status(messages: VellumUiMessages, locale: VellumLocale): string {
    switch (this.news) {
      case "at":
        return this.position(messages, locale);
      case "edge":
        return messages.annotationCursorEdge ?? "";
      case "started":
        return messages.annotationCursorStarted ?? "";
      case "tooSmall":
        return messages.annotationCursorTooSmall ?? "";
      case "cancelled":
        return messages.annotationCursorCancelled ?? "";
      case "placed":
        return messages.annotationCursorAdded ?? "";
      default:
        return "";
    }
  }

  private position(messages: VellumUiMessages, locale: VellumLocale): string {
    if (!this.at) return "";
    const { x, y } = this.at.point;
    return (messages.annotationCursorAt ?? "")
      .replace("{x}", formatPosition(x, this.digits.x, locale))
      .replace("{y}", formatPosition(y, this.digits.y, locale));
  }
}
