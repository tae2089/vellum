/** Reads the signed Wavefront OBJ position index before optional texture and normal indices. */
function parseObjPositionIndex(token: string): number {
  const slash = token.indexOf("/");
  const position = slash < 0 ? token : token.slice(0, slash);
  const digits = position[0] === "+" || position[0] === "-" ? position.slice(1) : position;
  return digits.length > 0 && !/\D/.test(digits) ? Number(position) : Number.NaN;
}

/** Tracks declaration order while storing mappings only for vertices retained in the mesh. */
export class ObjVertexIndices {
  private declaredCount = 0;
  private readonly retained = new Map<number, number>();

  declare(retainedIndex?: number): void {
    if (retainedIndex !== undefined) this.retained.set(this.declaredCount, retainedIndex);
    this.declaredCount++;
  }

  resolve(token: string): number | undefined {
    const index = parseObjPositionIndex(token);
    return this.retained.get(index < 0 ? this.declaredCount + index : index - 1);
  }
}
