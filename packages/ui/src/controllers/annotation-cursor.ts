import { type AnnotationPoint, canCreateAnnotation, type VellumUiMessages } from "@vellum/core";
import type { AnnotationController } from "./annotation-controller.js";

/** Stands for the keyboard where a draft names its pointer. Browsers never give a negative id. */
export const KEYBOARD_POINTER = -1;

export type AnnotationPlacement = (id: string) => void;

type CursorNews = "at" | "started" | "tooSmall" | "cancelled" | "placed";

/** The point on a page where the keyboard places an annotation. */
export class AnnotationCursor {
  /** `point` is on the page as it is seen, from 0 to 1. */
  at: { pageIndex: number; point: AnnotationPoint } | null = null;
  private news: CursorNews | null = null;
  private placementEpoch = 0;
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

  status(messages: VellumUiMessages): string {
    switch (this.news) {
      case "at":
        return this.position(messages);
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

  private position(messages: VellumUiMessages): string {
    if (!this.at) return "";
    const { x, y } = this.at.point;
    return (messages.annotationCursorAt ?? "")
      .replace("{x}", String(Math.round(x * 100)))
      .replace("{y}", String(Math.round(y * 100)));
  }
}
