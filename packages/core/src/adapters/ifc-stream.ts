import { documentWarnings } from "../document-warnings.js";
import type { RandomAccessSource } from "../random-access-source.js";
import { type IfcDocument, parseIfcStepDocument } from "./ifc-parser.js";
import { createStepLexer } from "./ifc-step-lexer.js";
import { streamTextChunks } from "./text-line-stream.js";

const MAX_PLACEMENT_LINES = 200_000;
const MAX_ENTITY_LINES = 50_000;
const MAX_STATEMENT_CHARS = 65_536;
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
  droppingStatement: boolean;
}

function isIfcHeaderStatement(line: string): boolean {
  return (
    line.startsWith("ISO-10303") ||
    line.startsWith("HEADER;") ||
    line.startsWith("ENDSEC;") ||
    line.startsWith("DATA;") ||
    line.startsWith("FILE_")
  );
}

function recordIfcStatement(s: IfcStreamState, full: string): void {
  if (isIfcHeaderStatement(full)) {
    s.retained.push(full);
    return;
  }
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

function appendIfcFragment(state: IfcStreamState, fragment: string): void {
  if (state.droppingStatement) return;
  const text = state.stmt ? fragment : fragment.trimStart();
  if (state.stmt.length + text.length > MAX_STATEMENT_CHARS) {
    state.truncated = true;
    state.droppingStatement = true;
    state.stmt = "";
    return;
  }
  state.stmt += text;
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
    droppingStatement: false,
  };
  const lexer = createStepLexer({
    onText: (text) => appendIfcFragment(s, text),
    onStatementEnd: () => {
      if (!s.droppingStatement) recordIfcStatement(s, s.stmt);
      s.stmt = "";
      s.droppingStatement = false;
    },
  });
  await streamTextChunks(source, (text) => {
    lexer.push(text);
    return undefined;
  });
  const closed = lexer.finish();
  const doc = parseIfcStepDocument(s.retained.join("\n"));
  if (!closed || s.stmt.startsWith("#")) {
    doc.parseStatus = "partial";
    doc.warnings = [...(doc.warnings ?? []), documentWarnings.ifcEntity];
  }
  if (s.truncated) {
    doc.parseStatus = "partial";
    doc.warnings = [
      ...(doc.warnings ?? []),
      "IFC entities truncated to fit streaming memory budget.",
    ];
  }
  return doc;
}
