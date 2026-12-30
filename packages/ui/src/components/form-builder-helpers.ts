import type { FormBuilderFieldType, FormFieldDraft, VellumUiMessages } from "@vellum-sdk/core";

export function formatOptionsText(options: readonly string[] = []): string {
  return options
    .map((option) => {
      const quoted = JSON.stringify(option);
      const canUsePlainText =
        option.length > 0 &&
        option === option.trim() &&
        !option.includes(",") &&
        quoted.slice(1, -1) === option;
      return canUsePlainText ? option : quoted;
    })
    .join(", ");
}

/** Reads plain comma-separated entries or JSON-quoted strings. Null indicates invalid syntax. */
export function parseOptionsText(raw: string): string[] | null {
  const options: string[] = [];
  const whitespace = /\s*/y;
  const quoted = /("(?:[^"\\]|\\.)*")\s*(?:,|$)/y;
  let cursor = 0;
  while (cursor < raw.length) {
    whitespace.lastIndex = cursor;
    whitespace.exec(raw);
    cursor = whitespace.lastIndex;
    if (raw[cursor] === '"') {
      quoted.lastIndex = cursor;
      const token = quoted.exec(raw)?.[1];
      if (!token) return null;
      try {
        options.push(JSON.parse(token));
      } catch {
        return null;
      }
      cursor = quoted.lastIndex;
    } else {
      const comma = raw.indexOf(",", cursor);
      const end = comma === -1 ? raw.length : comma;
      const option = raw.slice(cursor, end).trim();
      if (option) options.push(option);
      cursor = end + 1;
    }
  }
  return options;
}

export function areStringArraysEqual(a?: readonly string[], b?: readonly string[]): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  return left.every((value, idx) => value === right[idx]);
}

export function nextFieldSequence(existing: readonly FormFieldDraft[], currentSeq: number): number {
  const existingIds = new Set(existing.map((f) => f.id));
  let maxSeq = 0;
  for (const f of existing) {
    const m = /^field-(\d+)$/.exec(f.id);
    if (m?.[1]) maxSeq = Math.max(maxSeq, Number.parseInt(m[1], 10));
  }
  let seq = Math.max(currentSeq, maxSeq + 1);
  while (existingIds.has(`field-${seq}`)) seq += 1;
  return seq;
}

export function formatFieldTypeLabel(
  type: FormBuilderFieldType,
  messages: VellumUiMessages,
): string {
  switch (type) {
    case "text":
      return messages.formFieldTypeText;
    case "checkbox":
      return messages.formFieldTypeCheckbox;
    case "radio":
      return messages.formFieldTypeRadio;
    case "select":
      return messages.formFieldTypeSelect;
    case "signature":
      return messages.formFieldTypeSignature;
  }
}

export function getListItemTabIndex(
  fieldId: string,
  index: number,
  selectedId: string | null,
  drafts: readonly FormFieldDraft[],
): 0 | -1 {
  const hasSelected = selectedId !== null && drafts.some((d) => d.id === selectedId);
  if (hasSelected) return fieldId === selectedId ? 0 : -1;
  return index === 0 ? 0 : -1;
}

function resolveArrowTargetIndex(key: string, currentIndex: number, length: number): number | null {
  switch (key) {
    case "ArrowDown":
      return Math.min(length - 1, currentIndex + 1);
    case "ArrowUp":
      return Math.max(0, currentIndex - 1);
    case "Home":
      return 0;
    case "End":
      return length - 1;
    default:
      return null;
  }
}

export function handleFieldListKeydown(
  event: KeyboardEvent,
  drafts: readonly FormFieldDraft[],
  currentIndex: number,
  root: ShadowRoot | null,
  onSelect: (id: string) => void,
): void {
  if (event.isComposing || drafts.length === 0) return;
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    const item = drafts[currentIndex];
    if (item) onSelect(item.id);
    return;
  }
  const nextIndex = resolveArrowTargetIndex(event.key, currentIndex, drafts.length);
  if (nextIndex === null) return;
  event.preventDefault();
  const next = drafts[nextIndex];
  if (!next) return;
  onSelect(next.id);
  const buttons = root?.querySelectorAll<HTMLButtonElement>(".list-item");
  buttons?.[nextIndex]?.focus();
}
