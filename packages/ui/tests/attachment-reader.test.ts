import {
  enMessages,
  koMessages,
  type PdfAttachment,
  type PdfAttachmentRow,
} from "@vellum-sdk/core";
import type { TemplateResult } from "lit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requestActionConfirmation } from "../src/components/action-confirmation.js";
import { VellumAttachmentPanelElement } from "../src/components/attachment-panel.js";

vi.mock("../src/components/action-confirmation.js", () => ({
  requestActionConfirmation: vi.fn(),
}));

const confirm = vi.mocked(requestActionConfirmation);
const metadata = {
  id: "att-5",
  fileName: "example.txt",
  mimeType: "text/plain",
  description: "",
  size: 32,
  compressed: true,
};
const file: PdfAttachment = {
  ...metadata,
  size: 3,
  data: new Uint8Array([65, 66, 67]),
  compressed: false,
};

function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

function view(panel: VellumAttachmentPanelElement) {
  const actions: Array<(event: { currentTarget: HTMLButtonElement }) => Promise<void>> = [];
  function render(input: unknown): string {
    if (Array.isArray(input)) return input.map(render).join("");
    if (typeof input === "function") {
      actions.push(input as (typeof actions)[number]);
      return "";
    }
    if (input && typeof input === "object" && "strings" in input) {
      const { strings, values } = input as TemplateResult;
      return strings.map((part, i) => part + render(values[i])).join("");
    }
    return typeof input === "string" || typeof input === "number" ? String(input) : "";
  }
  const html = render(panel.render());
  return {
    html,
    actions,
    click: (index = 0) =>
      actions[index]({ currentTarget: { disabled: false } as HTMLButtonElement }),
  };
}

function setup(rows: PdfAttachmentRow[], managed = true) {
  const panel = new VellumAttachmentPanelElement();
  Object.defineProperties(panel, {
    isConnected: { value: true },
    shadowRoot: { value: { contains: () => true } },
  });
  panel.attachments = rows;
  const token = vi.fn(() => "first");
  if (managed) panel.getDownloadToken = token;
  const files: PdfAttachment[] = [];
  panel.addEventListener("attachment-download", (event) => {
    files.push((event as CustomEvent).detail.attachment);
  });
  return { panel, files, token };
}

function observeSave() {
  const click = vi.fn();
  vi.useFakeTimers();
  vi.stubGlobal("document", {
    createElement: () => ({ style: {}, click }),
    body: { appendChild: vi.fn(), removeChild: vi.fn() },
  });
  return click;
}

afterEach(() => {
  if (vi.isFakeTimers()) vi.runAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  confirm.mockReset();
});

describe("deferred PDF attachment rows", () => {
  it.each([koMessages.ui, enMessages.ui])(
    "shows stored size and a count limit without placeholder controls %#",
    (ui) => {
      const read = vi.fn(async () => file);
      const { panel } = setup([{ ...metadata, read }]);
      panel.messages = ui;
      expect(view(panel).html).toContain(ui.attachmentStoredSize);
      expect(view(panel).html).toContain("32 B");
      panel.attachments = [file];
      expect(view(panel).html).not.toContain(ui.attachmentStoredSize);
      panel.attachments = [
        { ...metadata, id: "", skippedReason: "PDF_ATTACHMENT_LIMIT_EXCEEDED", read },
      ];
      const { html, actions } = view(panel);
      expect(html).toContain('role="status"');
      expect(html).toContain(ui.attachmentCountLimit);
      expect(html).not.toContain("PDF_ATTACHMENT_LIMIT_EXCEEDED");
      expect(html).not.toContain("example.txt");
      expect(html).not.toContain('class="count"');
      expect(actions).toHaveLength(0);
      expect(read).not.toHaveBeenCalled();
    },
  );

  it("reads just the clicked row once before the host can cancel its actual attachment", async () => {
    const result = deferred<PdfAttachment>();
    const read = vi.fn(() => result.promise);
    const other = vi.fn(async () => file);
    const { panel, files } = setup([
      { ...metadata, id: "att-1", read: other },
      { ...metadata, read },
    ]);
    panel.addEventListener("attachment-download", (event) => event.preventDefault());
    const save = observeSave();
    const { click } = view(panel);
    expect(read).not.toHaveBeenCalled();
    const first = click(1);
    await click(1);
    await click(0);
    expect(files).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(view(panel).html).toContain("aria-busy=true");
    result.resolve(file);
    await first;
    expect(view(panel).html).not.toContain("aria-busy=true");
    expect(other).not.toHaveBeenCalled();
    expect(files).toEqual([file]);
    expect(confirm).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("retains cancel and approve behavior and discards a late approval after a document switch", async () => {
    const read = vi.fn(async () => file);
    const { panel, files, token } = setup([{ ...metadata, read }]);
    const save = observeSave();
    const { click } = view(panel);
    confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await click();
    expect(save).not.toHaveBeenCalled();
    await click();
    expect(save).toHaveBeenCalledTimes(1);
    confirm.mockImplementationOnce(async () => {
      await click();
      token.mockReturnValue("second");
      return true;
    });
    await click();
    expect(save).toHaveBeenCalledTimes(1);
    expect(files).toEqual([file, file, file]);
    expect(read).toHaveBeenCalledTimes(3);
    expect(confirm).toHaveBeenCalledTimes(3);
  });

  it.each(["token", "replacement", "disconnect", "changed reader"])(
    "ignores a stale read on %s",
    async (change) => {
      const result = deferred<PdfAttachment>();
      const row = { ...metadata, read: () => result.promise };
      const { panel, files, token } = setup([row]);
      const pending = view(panel).click();
      if (change === "token") token.mockReturnValue("second");
      if (change === "replacement") panel.attachments = [file];
      if (change === "disconnect") panel.disconnectedCallback();
      if (change === "changed reader") row.read = async () => file;
      result.resolve(file);
      await pending;
      expect(files).toEqual([]);
      expect(confirm).not.toHaveBeenCalled();
      expect(view(panel).html).not.toContain(enMessages.ui.attachmentReadFailed);
    },
  );

  it("releases a pending read on replacement without clearing the next busy state", async () => {
    const first = deferred<PdfAttachment>();
    const next = deferred<PdfAttachment>();
    const { panel, files } = setup([{ ...metadata, read: () => first.promise }]);
    const old = view(panel).click();
    panel.attachments = [{ ...metadata, read: () => next.promise }];
    (panel as unknown as { willUpdate(): void }).willUpdate();
    const pending = view(panel).click();
    first.resolve(file);
    await old;
    expect(view(panel).html).toContain("aria-busy=true");
    next.resolve(file);
    await pending;
    expect(files).toEqual([file]);
  });

  it("reports generic read failures, retries, and preserves standalone skip reasons", async () => {
    const read = vi
      .fn(async () => file)
      .mockRejectedValueOnce(new Error("internal reason"))
      .mockResolvedValueOnce({ ...file, skippedReason: "internal reason" });
    const { panel, files } = setup([{ ...metadata, read }], false);
    const save = observeSave();
    for (const ui of [koMessages.ui, enMessages.ui]) {
      panel.messages = ui;
      await view(panel).click();
      expect(view(panel).html).toContain(ui.attachmentReadFailed);
      expect(view(panel).html).not.toContain("internal reason");
      expect(files).toEqual([]);
      expect(save).not.toHaveBeenCalled();
    }
    await view(panel).click();
    expect(files).toEqual([file]);
    expect(save).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    expect(view(panel).html).not.toContain(enMessages.ui.attachmentReadFailed);
    panel.attachments = [{ ...file, skippedReason: "Attachment unavailable" }];
    expect(view(panel).html).toContain("Attachment unavailable");
  });

  it("keeps standalone eager downloads synchronous and cancelable", async () => {
    const { panel, files } = setup([file], false);
    const save = observeSave();
    panel.addEventListener("attachment-download", (event) => event.preventDefault(), {
      once: true,
    });
    const { click } = view(panel);
    const canceled = click();
    expect(files).toEqual([file]);
    expect(save).not.toHaveBeenCalled();
    const approved = click();
    expect(save).toHaveBeenCalledTimes(1);
    await Promise.all([canceled, approved]);
    expect(confirm).not.toHaveBeenCalled();
  });
});
