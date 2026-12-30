import { documentWarnings } from "../document-warnings.js";
import type { RandomAccessSource } from "../random-access-source.js";
import {
  classifyIfcEntityType,
  countUnsupportedIfcEntity,
  describeUnsupportedIfcEntities,
} from "./ifc-classification.js";
import {
  type IfcDocument,
  MAX_IFC_BYTES,
  MAX_IFC_ENTITIES,
  parseIfcStepDocument,
} from "./ifc-parser.js";
import { createStepLexer } from "./ifc-step-lexer.js";
import { readStepHeader } from "./ifc-step-scan.js";
import { findMatchingParenQuoteAware } from "./ifc-text.js";
import { streamTextChunks } from "./text-line-stream.js";

const MAX_PLACEMENT_LINES = 200_000;
const MAX_ENTITY_LINES = 50_000;
const MAX_STATEMENT_CHARS = 65_536;

interface IfcStreamState {
  required: string[];
  requiredChars: number;
  metadata: { beforeRequired: number; text: string }[];
  metadataChars: number;
  placements: number;
  entities: number;
  unsupportedCounts: Map<string, number>;
  incomplete: boolean;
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

function retainIfcStatement(
  s: IfcStreamState,
  text: string,
  kind: "header" | "placement" | "entity" | "metadata",
): void {
  const cost = text.length + 1;
  const addedEntities = kind === "header" ? 0 : 1;
  const requiredEntities = s.placements + s.entities;
  if (
    s.requiredChars + cost > MAX_IFC_BYTES ||
    requiredEntities + addedEntities > MAX_IFC_ENTITIES ||
    (kind === "placement" && s.placements >= MAX_PLACEMENT_LINES) ||
    (kind === "entity" && s.entities >= MAX_ENTITY_LINES)
  ) {
    s.truncated = true;
    return;
  }

  const exceedsCombinedBudget = () =>
    s.requiredChars + s.metadataChars + cost > MAX_IFC_BYTES ||
    requiredEntities + s.metadata.length + addedEntities > MAX_IFC_ENTITIES;

  if (kind === "metadata") {
    if (exceedsCombinedBudget()) {
      s.truncated = true;
      return;
    }
    s.metadata.push({ beforeRequired: s.required.length, text });
    s.metadataChars += cost;
    return;
  }

  // Withhold metadata when more room is needed for headers, placements, or building elements.
  while (exceedsCombinedBudget()) {
    const evicted = s.metadata.pop();
    if (!evicted) break;
    s.metadataChars -= evicted.text.length + 1;
    s.truncated = true;
  }
  s.required.push(text);
  s.requiredChars += cost;
  if (kind === "placement") s.placements++;
  if (kind === "entity") s.entities++;
}

function recordIfcStatement(s: IfcStreamState, full: string): void {
  if (isIfcHeaderStatement(full)) {
    retainIfcStatement(s, full, "header");
    return;
  }
  if (!full.startsWith("#")) return;
  const header = readStepHeader(full, 0);
  if (!header) return;
  if (header === "incomplete" || findMatchingParenQuoteAware(full, header.argsStart - 1) < 0) {
    s.incomplete = true;
    return;
  }
  switch (classifyIfcEntityType(header.type)) {
    case "placement":
    case "unit":
      retainIfcStatement(s, full, "placement");
      break;
    case "entity":
      retainIfcStatement(s, full, "entity");
      break;
    case "property":
    case "relation":
      retainIfcStatement(s, full, "metadata");
      break;
    case "unsupported":
      countUnsupportedIfcEntity(s.unsupportedCounts, header.type);
  }
}

function getRetainedIfcText(s: IfcStreamState): string {
  const ordered: string[] = [];
  let requiredIndex = 0;
  for (const { beforeRequired, text } of s.metadata) {
    while (requiredIndex < beforeRequired) ordered.push(s.required[requiredIndex++] ?? "");
    ordered.push(text);
  }
  return ordered.concat(s.required.slice(requiredIndex)).join("\n");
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

/** Streams STEP in bounded slices and retains the records needed for the IFC document summary. */
export async function streamIfcStepDocument(source: RandomAccessSource): Promise<IfcDocument> {
  const s: IfcStreamState = {
    required: [],
    requiredChars: 0,
    metadata: [],
    metadataChars: 0,
    placements: 0,
    entities: 0,
    unsupportedCounts: new Map(),
    incomplete: false,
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
  const doc = parseIfcStepDocument(getRetainedIfcText(s));
  if (!closed || s.incomplete || s.stmt.startsWith("#")) {
    doc.parseStatus = "partial";
    if (!doc.warnings?.includes(documentWarnings.ifcEntity)) {
      doc.warnings = [documentWarnings.ifcEntity, ...(doc.warnings ?? [])];
    }
  }
  const unsupported = describeUnsupportedIfcEntities(s.unsupportedCounts);
  doc.unclassifiedCount = (doc.unclassifiedCount ?? 0) + unsupported.count;
  if (unsupported.warnings.length) {
    doc.warnings = [...(doc.warnings ?? []), ...unsupported.warnings];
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
