const DAY_MS = 86_400_000;
const EPOCH_1900 = Date.UTC(1899, 11, 31);
const EPOCH_1904 = Date.UTC(1904, 0, 1);

/** Parses an OOXML ISO-8601 date cell (`t="d"`) into an Excel serial number (#1458). */
export function parseIsoDateToSerial(rawValue: string, date1904: boolean): number | null {
  const fields =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:Z|([+-])(\d{2}):(\d{2}))?)?$/i.exec(
      rawValue.trim(),
    );
  if (!fields) return null;
  const year = Number(fields[1]);
  const month = Number(fields[2]) - 1;
  const day = Number(fields[3]);
  const hour = Number(fields[4] ?? 0);
  const minute = Number(fields[5] ?? 0);
  const second = Number(fields[6] ?? 0);
  if (hour >= 24 || minute >= 60 || second >= 60) return null;

  // setUTCFullYear uses the supplied year even for 0000–0099.
  const date = new Date(0);
  const midnight = date.setUTCFullYear(year, month, day);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day)
    return null;

  const offsetHours = Number(fields[9] ?? 0);
  const offsetMinutes = Number(fields[10] ?? 0);
  if (offsetHours > 14 || offsetMinutes > 59 || (offsetHours === 14 && offsetMinutes !== 0))
    return null;
  const offsetMs = (fields[8] === "-" ? -1 : 1) * (offsetHours * 60 + offsetMinutes) * 60_000;
  const fractionMs = Number(fields[7]?.slice(0, 3).padEnd(3, "0") ?? 0);
  const timeMs = ((hour * 60 + minute) * 60 + second) * 1000 + fractionMs;
  const utcMs = midnight + timeMs - offsetMs;
  const utcDay = Math.floor(utcMs / DAY_MS);
  const days = utcDay - (date1904 ? EPOCH_1904 : EPOCH_1900) / DAY_MS;
  // Serial 60 is reserved for Excel's fictitious 29 February 1900.
  const serialDay = !date1904 && days >= 60 ? days + 1 : days;
  return serialDay + (utcMs - utcDay * DAY_MS) / DAY_MS;
}
