import { describe, expect, it, vi } from "vitest";
import { UiCustomizationRegistry } from "../src/controllers/ui-customization.js";

describe("Slice 28.2 modular UI customization API (#350)", () => {
  it("tracks disabled elements cleanly", () => {
    const reg = new UiCustomizationRegistry();
    reg.setDisabledElements(["print", " flatten ", ""]);
    expect(reg.isDisabled("print")).toBe(true);
    expect(reg.isDisabled("flatten")).toBe(true);
    expect(reg.isDisabled("save")).toBe(false);
    expect(reg.getDisabledElements()).toEqual(["print", "flatten"]);
  });

  it("registers, orders, and unregisters custom header items and panels", () => {
    const reg = new UiCustomizationRegistry();
    const click = vi.fn();
    reg.registerHeaderItem({ id: "b", label: "Second", order: 20, onClick: click });
    reg.registerHeaderItem({ id: "a", label: "First", order: 10, onClick: click });
    expect(reg.getHeaderItems().map((i) => i.id)).toEqual(["a", "b"]);
    expect(reg.unregisterHeaderItem("a")).toBe(true);
    expect(reg.getHeaderItems().map((i) => i.id)).toEqual(["b"]);

    reg.registerCustomPanel({ id: "audit", title: "Audit Log", render: () => "ok" });
    expect(reg.toggleCustomPanel("audit")).toBe(true);
    expect(reg.getActivePanel()?.id).toBe("audit");
    expect(reg.toggleCustomPanel("audit")).toBe(false);
    expect(reg.getActivePanel()).toBeNull();
    reg.toggleCustomPanel("audit");
    expect(reg.unregisterCustomPanel("audit")).toBe(true);
    expect(reg.getActivePanel()).toBeNull();
  });
});
