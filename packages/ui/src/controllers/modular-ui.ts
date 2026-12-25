export type ModularUiSlot = "header" | "leftPanel" | "rightPanel" | "footer";
export type ModularUiItemType = "button" | "toggle" | "divider" | "custom";

export interface ModularUiItem {
  id: string;
  type: ModularUiItemType;
  label?: string;
  action?: string;
  visible?: boolean;
  order?: number;
}

export interface ModularUiConfig {
  slots: Partial<Record<ModularUiSlot, readonly ModularUiItem[]>>;
}

export interface ModularUiValidationResult {
  valid: boolean;
  errors: string[];
}

const VALID_SLOTS = new Set<string>(["header", "leftPanel", "rightPanel", "footer"]);
const VALID_TYPES = new Set<string>(["button", "toggle", "divider", "custom"]);

/** Returns visible slot items sorted by ascending `order` (stable tie-break by original index) (#744). */
export function resolveSlotItems(config: ModularUiConfig, slot: ModularUiSlot): ModularUiItem[] {
  const raw = config.slots[slot] ?? [];
  return raw
    .map((item, idx) => ({ item, idx }))
    .filter(({ item }) => item.visible !== false)
    .sort((a, b) => (a.item.order ?? a.idx) - (b.item.order ?? b.idx) || a.idx - b.idx)
    .map(({ item }) => ({ ...item }));
}

/** Validates declarative Modular UI slot configuration and detects duplicate IDs (#744). */
export function validateModularUiConfig(config: ModularUiConfig): ModularUiValidationResult {
  const errors: string[] = [];
  const seenIds = new Set<string>();
  for (const [slotName, items] of Object.entries(config.slots ?? {})) {
    if (!VALID_SLOTS.has(slotName)) {
      errors.push(`Unknown slot "${slotName}".`);
      continue;
    }
    for (const item of items ?? []) {
      if (!item.id || typeof item.id !== "string") {
        errors.push(`Slot "${slotName}" contains an item without a valid string id.`);
      } else if (seenIds.has(item.id)) {
        errors.push(`Duplicate Modular UI item id "${item.id}".`);
      } else {
        seenIds.add(item.id);
      }
      if (!VALID_TYPES.has(item.type)) {
        errors.push(`Item "${item.id}" has unsupported type "${String(item.type)}".`);
      }
    }
  }
  return { valid: errors.length === 0, errors };
}
