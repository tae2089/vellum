import { describe, expect, it } from "vitest";
import {
  type ModularUiConfig,
  resolveSlotItems,
  validateModularUiConfig,
} from "../src/controllers/modular-ui.js";

describe("Phase 34.4 — Declarative Modular UI", () => {
  it("filters hidden items, sorts by order, and validates duplicate IDs", () => {
    const config: ModularUiConfig = {
      slots: {
        header: [
          { id: "zoom", type: "button", label: "Zoom", order: 3 },
          { id: "hidden", type: "button", label: "Hidden", visible: false, order: 1 },
          { id: "open", type: "button", label: "Open", order: 0 },
        ],
        footer: [{ id: "status", type: "custom", label: "Status" }],
      },
    };
    expect(validateModularUiConfig(config)).toEqual({ valid: true, errors: [] });
    expect(resolveSlotItems(config, "header").map((i) => i.id)).toEqual(["open", "zoom"]);

    const invalid: ModularUiConfig = {
      slots: {
        header: [
          { id: "dup", type: "button" },
          { id: "dup", type: "toggle" },
        ],
      },
    };
    expect(validateModularUiConfig(invalid).valid).toBe(false);
  });
});
