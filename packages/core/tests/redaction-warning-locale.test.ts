import { expect, it } from "vitest";
import { getMessages } from "../src/i18n.js";
import { formatOfficeWarning } from "../src/i18n-warnings-ko.js";

const messages = getMessages("ko").ui;

it.each([
  "Compressed content stream could not be decoded for marked-content review.",
  "Content stream could not be tokenized for marked-content Alt/ActualText scrubbing.",
])("shows the unreviewed-content redaction warning in Korean: %s", (warning) => {
  expect(messages.documentWarningMessages?.[warning]).toMatch(/[가-힣]/);
});

it.each([
  ["Scrubbed 1 marked-content Alt/ActualText entry inside compressed stream.", "1"],
  ["Scrubbed 3 marked-content Alt/ActualText entries inside compressed stream.", "3"],
  ["Scrubbed 1 marked-content Alt/ActualText entry inside content-stream marked content.", "1"],
  ["Scrubbed 4 marked-content Alt/ActualText entries inside content-stream marked content.", "4"],
  ["Scrubbed 1 accessibility Alt/ActualText metadata entry matching redacted text.", "1"],
  ["Scrubbed 12 accessibility Alt/ActualText metadata entries matching redacted text.", "12"],
])("shows the scrubbed-text redaction warning in Korean: %s", (warning, count) => {
  const text = formatOfficeWarning(warning, messages);
  expect(text).toMatch(/[가-힣]/);
  expect(text).toContain(`${count}개`);
});
