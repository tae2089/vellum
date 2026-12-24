import type { VellumUiMessages } from "@vellum/core";
import { html, type TemplateResult } from "lit";

export interface SearchBarProps {
  query: string;
  activeIndex: number;
  total: number;
  hasSearched: boolean;
  messages: VellumUiMessages;
  onQueryChange: (query: string) => void;
  onSubmitSearch: () => void;
  onNext: () => void;
  onPrev: () => void;
  onRedactMatches: () => void;
  onClose: () => void;
}

export function renderSearchBar(props: SearchBarProps): TemplateResult {
  const { query, activeIndex, total, hasSearched, messages } = props;
  const countText =
    total > 0 ? `${activeIndex + 1} / ${total}` : hasSearched ? messages.noResults : "";

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      props.onClose();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey) {
        props.onPrev();
      } else if (total > 0 && hasSearched) {
        props.onNext();
      } else {
        props.onSubmitSearch();
      }
    }
  };

  return html`
    <div class="search-bar" part="search-bar" role="search" aria-label=${messages.search}>
      <input
        class="search-input"
        type="text"
        .value=${query}
        placeholder=${messages.searchPlaceholder}
        aria-label=${messages.searchPlaceholder}
        @input=${(e: Event) => props.onQueryChange((e.target as HTMLInputElement).value)}
        @keydown=${handleKeyDown}
      />
      <button @click=${props.onSubmitSearch}>${messages.search}</button>
      <span class="search-count" role="status" aria-live="polite">${countText}</span>
      <button ?disabled=${total === 0} @click=${props.onPrev}>${messages.prev}</button>
      <button ?disabled=${total === 0} @click=${props.onNext}>${messages.next}</button>
      <button
        class="danger-btn"
        data-action="redact-matches"
        ?disabled=${total === 0}
        @click=${props.onRedactMatches}
      >
        ${messages.redactAllMatches}
      </button>
      <button @click=${props.onClose}>${messages.close}</button>
    </div>
  `;
}
