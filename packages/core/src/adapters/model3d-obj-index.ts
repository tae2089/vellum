/** Reads the signed Wavefront OBJ position index before optional texture and normal indices. */
export function parseObjPositionIndex(token: string): number {
  const slash = token.indexOf("/");
  const position = slash < 0 ? token : token.slice(0, slash);
  const digits = position[0] === "+" || position[0] === "-" ? position.slice(1) : position;
  return digits.length > 0 && !/\D/.test(digits) ? Number(position) : Number.NaN;
}
