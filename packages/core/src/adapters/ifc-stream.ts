import type { RandomAccessSource } from "../random-access-source.js";
import { type IfcDocument, parseIfcStepDocument } from "./ifc-parser.js";
import { streamTextLines } from "./text-line-stream.js";

const MAX_PLACEMENT_LINES = 200_000;
const MAX_ENTITY_LINES = 50_000;
const PLACEMENT_RE =
  /=\s*IFC(?:CARTESIANPOINT|DIRECTION|AXIS2PLACEMENT|LOCALPLACEMENT|SIUNIT|UNITASSIGNMENT)/i;
const ENTITY_RE = /=\s*IFC(?:WALL|COLUMN|SLAB|DOOR|WINDOW|BEAM|SPACE|BUILDING|PROJECT|STOREY)/i;

/**
 * Streams a 1 GB+ IFC STEP file in `4 MiB` chunks, retaining schema headers, placement nodes,
 * and spatial/building entities up to safe in-memory budgets (#3974, #3993).
 */
interface IfcStreamState {
  retained: string[];
  placements: number;
  entities: number;
  truncated: boolean;
  stmt: string;
}

function isIfcHeaderLine(line: string): boolean {
  return (
    line.startsWith("ISO-10303") ||
    line.startsWith("HEADER;") ||
    line.startsWith("ENDSEC;") ||
    line.startsWith("DATA;") ||
    line.startsWith("FILE_")
  );
}

function recordIfcStatement(s: IfcStreamState, full: string): void {
  if (!full.startsWith("#")) return;
  if (PLACEMENT_RE.test(full)) {
    if (s.placements < MAX_PLACEMENT_LINES) {
      s.retained.push(full);
      s.placements++;
    } else s.truncated = true;
    return;
  }
  if (ENTITY_RE.test(full)) {
    if (s.entities < MAX_ENTITY_LINES) {
      s.retained.push(full);
      s.entities++;
    } else s.truncated = true;
  }
}

/**
 * Streams a 1 GB+ IFC STEP file in `4 MiB` chunks, retaining schema headers, placement nodes,
 * and spatial/building entities up to safe in-memory budgets (#3974, #3993).
 */
export async function streamIfcStepDocument(source: RandomAccessSource): Promise<IfcDocument> {
  const s: IfcStreamState = {
    retained: [],
    placements: 0,
    entities: 0,
    truncated: false,
    stmt: "",
  };
  await streamTextLines(source, (raw) => {
    const line = raw.trim();
    if (!line) return undefined;
    if (isIfcHeaderLine(line)) {
      s.retained.push(line);
      return undefined;
    }
    s.stmt += line;
    if (!line.endsWith(";")) {
      if (s.stmt.length > 65_536) s.stmt = "";
      return undefined;
    }
    const full = s.stmt;
    s.stmt = "";
    recordIfcStatement(s, full);
    return undefined;
  });
  const doc = parseIfcStepDocument(s.retained.join("\n"));
  if (s.truncated) {
    doc.warnings = [
      ...(doc.warnings ?? []),
      "IFC entities truncated to fit streaming memory budget.",
    ];
  }
  return doc;
}
