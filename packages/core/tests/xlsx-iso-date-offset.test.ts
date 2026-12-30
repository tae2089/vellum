import { describe, expect, it } from "vitest";
import { parseIsoDateToSerial } from "../src/adapters/xlsx/xlsx-numfmt-date.js";

describe.each([false, true])("ISO date offsets with date1904=%s", (date1904) => {
  it.each([
    ["2024-01-01T09:00:00+09:00", "2024-01-01T00:00:00Z"],
    ["2024-01-01T00:30:00+09:00", "2023-12-31T15:30:00Z"],
    ["2024-01-31T22:45:00.1234-03:30", "2024-02-01T02:15:00.123Z"],
    ["2024-01-01T09:00+00:00", "2024-01-01T09:00Z"],
    ["2024-01-01T09:00-00:00", "2024-01-01T09:00Z"],
    ["2024-01-01T14:00:00+14:00", "2024-01-01"],
    ["2024-01-01T09:00:00", "2024-01-01T09:00:00Z"],
    ["1900-03-01T00:00:00+01:00", "1900-02-28T23:00:00Z"],
    ["1900-02-28T23:00:00-01:00", "1900-03-01T00:00:00Z"],
    ["1904-01-01T00:00:00+01:00", "1903-12-31T23:00:00Z"],
  ])("converts %s to the same serial as %s", (input, utc) => {
    const control = parseIsoDateToSerial(utc, date1904);
    expect(control).not.toBeNull();
    expect(parseIsoDateToSerial(input, date1904)).toBe(control);
  });

  it("uses the selected epoch for four-digit years and the 1900 leap-day gap", () => {
    expect(parseIsoDateToSerial("0043-01-01T01:00:00+01:01", date1904)).toBe(
      (date1904 ? -679716 : -678255) + 1439 / 1440,
    );
    expect(parseIsoDateToSerial("2024-01-01T09:00:00+09:00", date1904)).toBe(
      date1904 ? 43830 : 45292,
    );
  });

  it.each([
    "2024-01-01T09:00:00+14:01",
    "2024-01-01T09:00:00-24:00",
    "2024-01-01T09:00:00+09:60",
    "2024-01-01T09:00:00+09",
    "2024-01-01T09:00:00+0900",
    "2024-01-01T09:00:00+9:00",
    "2024-01-01T09:00:00+09:00Z",
    "2024-01-01+09:00",
  ])("rejects %s", (input) => {
    expect(parseIsoDateToSerial(input, date1904)).toBeNull();
  });
});
