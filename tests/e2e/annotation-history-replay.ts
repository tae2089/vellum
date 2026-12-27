import type {
  Annotation,
  AnnotationHistoryState,
  AnnotationRect,
  PdfWorkerClient,
} from "../../packages/core/src/index.js";

type HistoryRecord = {
  id: string;
  pageIndex: number;
  rect: [x: number, y: number, width: number, height: number];
  inReplyTo: string | null;
  text: string;
};

type HistoryStep = AnnotationHistoryState & {
  op: "add" | "update" | "merge" | "move" | "rotate" | "undo" | "redo" | "remove";
  record?: string;
  xfdf?: string;
  from?: number;
  to?: number;
  pageIndex?: number;
  degrees?: number;
  id?: string;
  expected: string[];
};

export type HistoryScenario = {
  scenario: string;
  epsilon: number;
  pageCount: number;
  records: Record<string, HistoryRecord>;
  steps: HistoryStep[];
};

type HistoryResult = AnnotationHistoryState & {
  fields: string[];
  items: Array<{ pageIndex: number; rect: AnnotationRect; reply: boolean }>;
};

function note(record: HistoryRecord): Annotation {
  const [x, y, width, height] = record.rect;
  return {
    id: record.id,
    pageIndex: record.pageIndex,
    rect: { x, y, width, height },
    color: { r: 255, g: 235, b: 59, a: 255 },
    author: null,
    createdAt: null,
    inReplyTo: record.inReplyTo,
    kind: { type: "note", contents: record.text },
  };
}

async function applyPageStep(client: PdfWorkerClient, step: HistoryStep, pageCount: number) {
  if (step.op === "move") {
    if (step.from === undefined) return "from";
    if (step.to === undefined) return "to";
    const moved = await client.movePage(step.from, step.to);
    return moved.pageCount === pageCount ? null : "pageCount";
  }
  const { pageIndex, degrees } = step;
  if (pageIndex === undefined) return "pageIndex";
  if (degrees !== 90 && degrees !== 180 && degrees !== 270) return "degrees";
  const rotated = await client.rotatePage(pageIndex, degrees);
  return rotated.pageCount === pageCount ? null : "pageCount";
}

function check(condition: boolean, field: string) {
  return condition ? null : field;
}

async function applyStep(client: PdfWorkerClient, scenario: HistoryScenario, step: HistoryStep) {
  switch (step.op) {
    case "add":
    case "update": {
      const record = step.record && scenario.records[step.record];
      if (!record) return "record";
      const mark = note(record);
      if (step.op === "update") return check(await client.updateAnnotation(mark), "update");
      return check((await client.addAnnotation(mark)) === mark.id, "id");
    }
    case "merge":
      if (step.xfdf === undefined) return "xfdf";
      return check((await client.importXfdf(step.xfdf, { mode: "merge" })) > 0, "xfdf");
    case "move":
    case "rotate":
      return applyPageStep(client, step, scenario.pageCount);
    case "undo":
      return check(await client.undo(), "undo");
    case "redo":
      return check(await client.redo(), "redo");
    case "remove":
      if (step.id === undefined) return "id";
      return check(await client.removeAnnotation(step.id), "remove");
    default:
      return "op";
  }
}

function failure(field: string): HistoryResult {
  return { fields: [field], items: [], canUndo: false, canRedo: false };
}

function compareRecord(
  expected: HistoryRecord,
  actual: Annotation,
  epsilon: number,
  fields: Set<string>,
) {
  if (actual.pageIndex !== expected.pageIndex) fields.add("pageIndex");
  if ((actual.inReplyTo ?? null) !== expected.inReplyTo) fields.add("inReplyTo");
  if (actual.kind.type !== "note") fields.add("kind");
  else if (actual.kind.contents !== expected.text) fields.add("text");
  const dimensions = ["x", "y", "width", "height"] as const;
  for (const [i, key] of dimensions.entries()) {
    const delta = Math.abs(actual.rect[key] - expected.rect[i]);
    if (!Number.isFinite(delta) || delta > epsilon) fields.add(`rect.${key}`);
  }
}

/** Match by ID before comparing order, so a reorder does not look like a series of edits. */
export function compareHistoryStep(
  scenario: HistoryScenario,
  index: number,
  annotations: readonly Annotation[],
  history: AnnotationHistoryState,
): HistoryResult {
  const step = scenario.steps[index];
  if (!step) return failure("steps");
  if (!Number.isFinite(scenario.epsilon) || scenario.epsilon < 0) return failure("epsilon");
  const fields = new Set<string>();
  const items: HistoryResult["items"] = [];
  const byId = new Map(annotations.map((mark) => [mark.id, mark]));
  const seen = new Set<string>();
  if (annotations.length !== step.expected.length) fields.add("count");
  if (byId.size !== annotations.length) fields.add("id");
  for (const [i, alias] of step.expected.entries()) {
    const record = scenario.records[alias];
    if (!record) {
      fields.add("record");
      continue;
    }
    const actual = byId.get(record.id);
    if (!actual || seen.has(record.id)) {
      fields.add("id");
      continue;
    }
    seen.add(record.id);
    if (annotations[i]?.id !== record.id) fields.add("order");
    compareRecord(record, actual, scenario.epsilon, fields);
    const { x, y, width, height } = actual.rect;
    items.push({
      pageIndex: actual.pageIndex,
      rect: { x, y, width, height },
      reply: actual.inReplyTo != null,
    });
  }
  const { canUndo, canRedo } = history;
  if (canUndo !== step.canUndo) fields.add("canUndo");
  if (canRedo !== step.canRedo) fields.add("canRedo");
  return { fields: [...fields], items: fields.size ? [] : items, canUndo, canRedo };
}

/** Run a single step on the existing Worker. Keep annotation data and errors inside the browser. */
export async function replayHistoryStep(
  client: PdfWorkerClient,
  scenario: HistoryScenario,
  index: number,
): Promise<HistoryResult> {
  const step = scenario.steps[index];
  if (!step) return failure("steps");
  let field = "op";
  try {
    const invalid = await applyStep(client, scenario, step);
    if (invalid) return failure(invalid);
    field = "annotations";
    const annotations = await client.listAnnotations();
    field = "history";
    const history = await client.getHistoryState();
    field = "expected";
    return compareHistoryStep(scenario, index, annotations, history);
  } catch {
    return failure(field);
  }
}

// Change only the local snapshot so the next step still reads the real store.
async function checkComparison(
  client: PdfWorkerClient,
  fixture: HistoryScenario,
): Promise<string[]> {
  const items = await client.listAnnotations();
  const history = await client.getHistoryState();
  const compare = () => compareHistoryStep(fixture, 0, items, history).fields;
  items[0].rect.x += fixture.epsilon / 2;
  if (compare().length) return ["tolerance"];
  items[0].rect.x += 2 * fixture.epsilon;
  items[0].kind = { type: "note", contents: "different" };
  const mismatch = compare();
  return mismatch.length === 2 && mismatch.includes("rect.x") && mismatch.includes("text")
    ? []
    : ["comparison"];
}

export async function runHistory(client: PdfWorkerClient, fixture: HistoryScenario) {
  let step = 0;
  try {
    for (const index of fixture.steps.keys()) {
      step = index + 1;
      const { fields } = await replayHistoryStep(client, fixture, index);
      if (fields.length) return { step, fields };
      if (index === 0) {
        const control = await checkComparison(client, fixture);
        if (control.length) return { step, fields: control };
      }
    }
    return { step, fields: [] };
  } catch {
    return { step, fields: ["operation"] };
  }
}
