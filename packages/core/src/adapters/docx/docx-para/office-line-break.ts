const OPENING = "([{«‹‘“〈《「『【〔〖〘〚（［｛｟｢";
const CLOSING = ")]},.!?:;%»›’”〉》」』】〕〗〙〛）、。，．！？：；］｝｠｣､｡…‥％";

/** Common East Asian line-edge restrictions; callers still decide which boundaries are wrap opportunities. */
export function canBreakOfficeLine(previous: string, next: string): boolean {
  const before = previous.at(-1);
  const after = next[0];
  return !(before && OPENING.includes(before)) && !(after && CLOSING.includes(after));
}

/** Groups adjacent units into an indivisible span when line-edge punctuation prohibits the break. */
export function* groupOfficeLineUnits<T>(
  units: Iterable<T>,
  textOf: (unit: T) => string,
  enabled: boolean,
): Iterable<T[]> {
  let group: T[] = [];
  let previous = "";
  for (const unit of units) {
    const next = textOf(unit);
    if (group.length && (!enabled || !previous || !next || canBreakOfficeLine(previous, next))) {
      yield group;
      group = [];
    }
    group.push(unit);
    previous = next;
  }
  if (group.length) yield group;
}
