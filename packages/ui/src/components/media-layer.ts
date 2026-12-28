import type { PageInfo, Rotation, VellumLocale } from "@vellum/core";
import { css, html, LitElement, nothing } from "lit";
import { elementStyle, rectStyle } from "../styles/element-style.js";
import { rotateNormalizedRect } from "./form-layer.js";

type Clip = NonNullable<PageInfo["media"]>[number];

const TEXT = {
  en: {
    audio: "Play sound: {title}",
    video: "Play video: {title}",
    close: "Close player",
    failed: "This clip cannot be played.",
  },
  ko: {
    audio: "소리 재생: {title}",
    video: "동영상 재생: {title}",
    close: "재생기 닫기",
    failed: "이 파일은 재생할 수 없습니다.",
  },
} as const;

/**
 * The sound and video of one page (#3381). Nothing is read until a button is pressed; the
 * bytes are released when the page scrolls out of view or leaves the document.
 */
class VellumPageMedia extends LitElement {
  static override properties = {
    page: { attribute: false },
    rotation: { type: Number },
    locale: { type: String },
    playing: { state: true },
    failed: { state: true },
  };
  static override styles = css`
    :host { position: absolute; inset: 0; pointer-events: none; z-index: 6; }
    .clip { position: absolute; display: flex; flex-direction: column; justify-content: flex-end;
      align-items: flex-start; gap: 4px; min-width: 0; }
    button, audio, video, p { pointer-events: auto; }
    button { font: 13px sans-serif; padding: 4px 10px; border-radius: 6px; border: 1px solid #334155;
      background: #ffffffee; color: #0f172a; cursor: pointer; max-width: 100%; overflow: hidden;
      text-overflow: ellipsis; white-space: nowrap; }
    button:focus-visible { outline: 3px solid #2563eb; outline-offset: 2px; }
    video { width: 100%; max-height: 100%; min-height: 0; background: #000; }
    audio { width: 100%; min-width: 220px; }
    p { margin: 0; font: 13px sans-serif; background: #fff; color: #b91c1c; padding: 4px 8px; }
  `;

  declare page: PageInfo;
  declare rotation: Rotation;
  declare locale: VellumLocale;
  declare playing: ReadonlyMap<string, string>;
  declare failed: ReadonlySet<string>;
  private observer?: IntersectionObserver;
  /** Bumped by every release, so that a late read does not start playing. */
  private generation = 0;

  constructor() {
    super();
    this.rotation = 0;
    this.locale = "en";
    this.playing = new Map();
    this.failed = new Set();
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (typeof IntersectionObserver === "undefined") return;
    this.observer = new IntersectionObserver((entries) => {
      if (entries.every((entry) => !entry.isIntersecting)) this.release();
    });
    this.observer.observe(this);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.observer?.disconnect();
    this.release();
  }

  override willUpdate(changed: Map<string, unknown>): void {
    const before = changed.get("page") as PageInfo | undefined;
    // Another document may reuse this element for its own page.
    if (before && before.media !== this.page.media) this.release();
  }

  private release(): void {
    this.generation += 1;
    for (const url of this.playing.values()) URL.revokeObjectURL(url);
    if (this.playing.size) this.playing = new Map();
  }

  private stop(id: string): void {
    const url = this.playing.get(id);
    if (!url) return;
    URL.revokeObjectURL(url);
    const playing = new Map(this.playing);
    playing.delete(id);
    this.playing = playing;
    void this.updateComplete.then(() =>
      this.renderRoot.querySelector<HTMLElement>(`[data-clip="${id}"] button`)?.focus(),
    );
  }

  private async start(clip: Clip): Promise<void> {
    const generation = this.generation;
    const bytes = await clip.load().catch(() => null);
    if (generation !== this.generation || !this.isConnected) return;
    if (!bytes) {
      this.failed = new Set([...this.failed, clip.id]);
      return;
    }
    const url = URL.createObjectURL(new Blob([bytes.slice()], { type: clip.mimeType }));
    this.playing = new Map([...this.playing, [clip.id, url]]);
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLMediaElement>(`[data-clip="${clip.id}"] [src]`)?.focus();
  }

  private player(clip: Clip, url: string) {
    const fail = () => {
      this.failed = new Set([...this.failed, clip.id]);
      this.stop(clip.id);
    };
    return clip.kind === "video"
      ? html`<video src=${url} controls autoplay playsinline aria-label=${clip.title} @error=${fail}></video>`
      : html`<audio src=${url} controls autoplay aria-label=${clip.title} @error=${fail}></audio>`;
  }

  private clip(clip: Clip, index: number) {
    const text = TEXT[this.locale] ?? TEXT.en;
    const { width, height } = this.page;
    // Without a poster the clips are listed up from the lower left corner.
    const rect = clip.rect
      ? {
          left: clip.rect.x / width,
          top: clip.rect.y / height,
          width: clip.rect.width / width,
          height: clip.rect.height / height,
        }
      : { left: 0.02, top: 0.9 - index * 0.09, width: 0.5, height: 0.08 };
    const url = this.playing.get(clip.id);
    const label = text[clip.kind].replace("{title}", clip.title);
    return html`
      <div class="clip" data-clip=${clip.id} ${elementStyle(rectStyle(rotateNormalizedRect(rect, this.rotation)))}
        @pointerdown=${(e: Event) => e.stopPropagation()} @click=${(e: Event) => e.stopPropagation()}
        @keydown=${(e: KeyboardEvent) => {
          e.stopPropagation();
          if (e.key === "Escape") this.stop(clip.id);
        }}>
        ${this.failed.has(clip.id) ? html`<p role="alert">${text.failed}</p>` : nothing}
        ${
          url
            ? html`${this.player(clip, url)}
              <button type="button" @click=${() => this.stop(clip.id)}>${text.close}</button>`
            : html`<button type="button" title=${label} @click=${() => this.start(clip)}>▶ ${label}</button>`
        }
      </div>
    `;
  }

  override render() {
    return this.page?.media?.map((clip, index) => this.clip(clip, index)) ?? nothing;
  }
}

if (!customElements.get("vellum-page-media"))
  customElements.define("vellum-page-media", VellumPageMedia);

export function renderMediaLayer(page: PageInfo, rotation: Rotation, locale?: VellumLocale) {
  if (!page.media?.length) return nothing;
  return html`<vellum-page-media .page=${page} .rotation=${rotation} .locale=${locale ?? "en"}></vellum-page-media>`;
}
