import { formatErrorMessage, type VellumLocale, type VellumUiMessages } from "@vellum-sdk/core";
import { html, type TemplateResult } from "lit";
import type { SearchController, SearchErrorCode } from "../controllers/search-controller.js";

export function searchBarState(search: SearchController, locale?: VellumLocale) {
  const { query, activeIndex, total, hasSearched, wholeWord, regex, errorCode } = search;
  return { query, activeIndex, total, hasSearched, wholeWord, regex, errorCode, locale };
}

export interface SearchBarProps {
  errorCode?: SearchErrorCode | null;
  locale?: VellumLocale;
  query: string;
  activeIndex: number;
  total: number;
  hasSearched: boolean;
  wholeWord: boolean;
  regex: boolean;
  readOnly?: boolean;
  messages: VellumUiMessages;
  onQueryChange: (query: string) => void;
  onToggleWholeWord: () => void;
  onToggleRegex: () => void;
  onSubmitSearch: () => void;
  onNext: () => void;
  onPrev: () => void;
  onRedactMatches: (trigger: HTMLButtonElement) => void;
  onClose: () => void;
}

function searchStatus(props: SearchBarProps): string {
  const { activeIndex, total, hasSearched, messages, errorCode } = props;
  if (errorCode === "REGEX_LIMIT_EXCEEDED") return messages.regexLimitExceeded;
  if (errorCode) return formatErrorMessage(errorCode, props.locale);
  if (total > 0) return `${activeIndex + 1} / ${total}`;
  return hasSearched ? messages.noResults : "";
}

export function renderSearchBar(props: SearchBarProps): TemplateResult {
  const { query, total, hasSearched, messages, errorCode } = props;
  const hasMatches = total > 0 && !errorCode;
  const invalidPattern = errorCode === "INVALID_REGEX" || errorCode === "REGEX_LIMIT_EXCEEDED";

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey) {
        props.onPrev();
      } else if (hasMatches && hasSearched) {
        props.onNext();
      } else {
        props.onSubmitSearch();
      }
    }
  };

  return html`
    <div id="document-search" class="search-bar" part="search-bar" role="search" aria-label=${messages.search}>
      <div class="search-query">
        <input
          class="search-input"
          type="text"
          aria-invalid=${invalidPattern ? "true" : "false"}
          aria-describedby="search-status"
          .value=${query}
          placeholder=${messages.searchPlaceholder}
          aria-label=${messages.searchPlaceholder}
          @input=${(e: Event) => props.onQueryChange((e.target as HTMLInputElement).value)}
          @keydown=${handleKeyDown}
        />
        <button
          class=${props.wholeWord ? "active-toggle" : ""}
          data-action="toggle-whole-word"
          aria-pressed=${props.wholeWord ? "true" : "false"}
          @click=${props.onToggleWholeWord}
        >
          ${messages.wholeWord}
        </button>
        <button
          class=${props.regex ? "active-toggle" : ""}
          data-action="toggle-regex"
          aria-pressed=${props.regex ? "true" : "false"}
          @click=${props.onToggleRegex}
        >
          ${messages.regex}
        </button>
        <button @click=${props.onSubmitSearch}>${messages.search}</button>
      </div>
      <div class="search-actions">
        <span id="search-status" class="search-count" role="status" aria-live="polite">${searchStatus(props)}</span>
        <button ?disabled=${!hasMatches} @click=${props.onPrev}>${messages.prev}</button>
        <button ?disabled=${!hasMatches} @click=${props.onNext}>${messages.next}</button>
        <button
          class="danger-btn"
          data-action="redact-matches"
          ?disabled=${!hasMatches || Boolean(props.readOnly)}
          @click=${(event: MouseEvent) => props.onRedactMatches(event.currentTarget as HTMLButtonElement)}
        >
          ${messages.redactAllMatches}
        </button>
        <button @click=${props.onClose}>${messages.close}</button>
      </div>
    </div>
  `;
}
