export interface HotkeyBinding {
  action: string;
  combo: string;
  descriptionKey?: string;
}

export interface HotkeyRebindResult {
  action: string;
  combo: string;
  conflictAction: string | null;
}

export type HotkeyHandler = (event: KeyboardEvent) => void;

const MODIFIER_ORDER = ["ctrl", "alt", "shift", "meta"] as const;
const MODIFIER_ALIASES = new Map<string, (typeof MODIFIER_ORDER)[number]>([
  ["ctrl", "ctrl"],
  ["control", "ctrl"],
  ["alt", "alt"],
  ["option", "alt"],
  ["shift", "shift"],
  ["meta", "meta"],
  ["cmd", "meta"],
  ["command", "meta"],
  ["super", "meta"],
]);

/** Canonicalizes a shortcut string into sorted lowercase modifiers + key (preserving literal `+`, #933). */
export function normalizeKeyCombo(combo: string): string {
  if (combo === " ") return "space";
  if (combo === "+") return "+";
  const placeholder = "\u0000plus\u0000";
  const safeCombo = combo.endsWith("++")
    ? `${combo.slice(0, -1)}${placeholder}`
    : combo.replaceAll("+++", `+${placeholder}+`);
  const parts = safeCombo
    .split("+")
    .map((p) => (p === placeholder ? "+" : p === " " ? "space" : p.trim().toLowerCase()))
    .filter(Boolean);
  const mods = new Set<(typeof MODIFIER_ORDER)[number]>();
  let key = "";
  for (const part of parts) {
    const mod = MODIFIER_ALIASES.get(part);
    if (mod) mods.add(mod);
    else key = part === " " ? "space" : part;
  }
  if (!key) return "";
  const ordered = MODIFIER_ORDER.filter((m) => mods.has(m));
  return [...ordered, key].join("+");
}

/** Converts a browser `KeyboardEvent` into a canonical shortcut string. */
export function eventToKeyCombo(event: {
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}): string {
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("ctrl");
  if (event.altKey) parts.push("alt");
  if (event.shiftKey) parts.push("shift");
  if (event.metaKey) parts.push("meta");
  const rawKey = event.key === " " ? "space" : event.key.toLowerCase();
  if (!MODIFIER_ALIASES.has(rawKey)) parts.push(rawKey);
  return normalizeKeyCombo(parts.join("+"));
}

export const DEFAULT_VIEWER_HOTKEYS: readonly HotkeyBinding[] = [
  { action: "next-page", combo: "arrowright" },
  { action: "prev-page", combo: "arrowleft" },
  { action: "zoom-in", combo: "ctrl+=" },
  { action: "zoom-out", combo: "ctrl+-" },
  { action: "fit-width", combo: "ctrl+0" },
  { action: "search", combo: "ctrl+f" },
  { action: "undo", combo: "ctrl+z" },
  { action: "redo", combo: "ctrl+shift+z" },
  { action: "play-pause", combo: "space" },
  { action: "capture-frame", combo: "s", descriptionKey: "captureFrame" },
];

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  if (el.isContentEditable) return true;
  const tag = (el.tagName ?? "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function isInteractiveButtonTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const tag = ((target as { tagName?: string }).tagName ?? "").toUpperCase();
  return tag === "BUTTON" || tag === "A" || tag === "SUMMARY";
}

function hasModifier(combo: string): boolean {
  return combo.includes("ctrl+") || combo.includes("alt+") || combo.includes("meta+");
}

/** Customizable keyboard shortcut registry with conflict detection and editable-input guards (#770). */
export class HotkeyRegistry {
  private readonly bindings = new Map<string, HotkeyBinding>();
  private readonly handlers = new Map<string, HotkeyHandler>();

  constructor(defaults: readonly HotkeyBinding[] = []) {
    for (const binding of defaults) {
      const combo = normalizeKeyCombo(binding.combo);
      if (combo) this.releaseCombo(binding.action, combo);
      this.bindings.set(binding.action, { ...binding, combo });
    }
  }

  private releaseCombo(action: string, combo: string): string | null {
    for (const [otherAction, binding] of this.bindings) {
      if (otherAction !== action && binding.combo === combo) {
        binding.combo = "";
        return otherAction;
      }
    }
    return null;
  }

  register(action: string, combo: string, handler: HotkeyHandler, descriptionKey?: string): void {
    const normalized = normalizeKeyCombo(combo);
    if (!normalized) {
      throw new Error(`Invalid hotkey combo "${combo}": a non-modifier key is required.`);
    }
    this.releaseCombo(action, normalized);
    this.bindings.set(action, {
      action,
      combo: normalized,
      ...(descriptionKey ? { descriptionKey } : {}),
    });
    this.handlers.set(action, handler);
  }

  /** Rebinds `action` to `newCombo`, reporting any previous action that owned the combo. */
  rebind(action: string, newCombo: string): HotkeyRebindResult {
    const normalized = normalizeKeyCombo(newCombo);
    if (!normalized) {
      throw new Error(`Invalid hotkey combo "${newCombo}": a non-modifier key is required.`);
    }
    const conflictAction = this.releaseCombo(action, normalized);
    const existing = this.bindings.get(action);
    this.bindings.set(action, {
      action,
      combo: normalized,
      ...(existing?.descriptionKey ? { descriptionKey: existing.descriptionKey } : {}),
    });
    return { action, combo: normalized, conflictAction };
  }

  unbind(action: string): boolean {
    this.handlers.delete(action);
    return this.bindings.delete(action);
  }

  getBindings(): HotkeyBinding[] {
    return [...this.bindings.values()].map((b) => ({ ...b }));
  }

  getActionForCombo(combo: string): string | null {
    const normalized = normalizeKeyCombo(combo);
    if (!normalized) return null;
    for (const [action, binding] of this.bindings.entries()) {
      if (binding.combo === normalized) return action;
    }
    return null;
  }

  /** Dispatches a `KeyboardEvent` to its matching action handler; returns true when handled. */
  handleKeyDown(event: KeyboardEvent): boolean {
    const combo = eventToKeyCombo(event);
    if (!combo) return false;
    if (isEditableTarget(event.target) && !hasModifier(combo)) return false;
    if (combo === "space" && isInteractiveButtonTarget(event.target)) return false;
    const action = this.getActionForCombo(combo);
    if (!action) return false;
    const handler = this.handlers.get(action);
    if (!handler) return false;
    if (typeof event.preventDefault === "function") event.preventDefault();
    handler(event);
    return true;
  }
}
