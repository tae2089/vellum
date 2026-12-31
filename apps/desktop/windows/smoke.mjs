// Drives the real app on Windows: opens a PDF, cancels a save, then saves.
//   node apps/desktop/windows/smoke.mjs <smoke build .exe> <folder for the screenshot>
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium } from "@playwright/test";

const [exe, shots] = process.argv.slice(2).map((arg) => path.resolve(arg));
const sample = path.resolve("tests/fixtures/korean-sample.pdf");
const folder = realpathSync.native(mkdtempSync(path.join(tmpdir(), "vellum-")));

async function waitFor(what, check) {
  for (const end = Date.now() + 60_000; Date.now() < end; await sleep(500)) {
    const value = await Promise.resolve()
      .then(check)
      .catch(() => undefined);
    if (value) return value;
  }
  throw new Error(`Timed out: ${what}`);
}

async function powershell(...args) {
  const flags = ["-NoProfile", "-ExecutionPolicy", "Bypass"];
  await promisify(execFile)("powershell", [...flags, ...args], { timeout: 120_000 });
}

/** Saves under the given path, or cancels without one. Must not block: the page opens the dialog meanwhile. */
function answerSaveDialog(saveAs) {
  const script = path.resolve("apps/desktop/windows/save-dialog.ps1");
  const target = saveAs ? ["-SaveAs", saveAs] : [];
  return powershell("-File", script, "-AppId", String(app.pid), ...target);
}

/** The page's own screenshot cannot show a system dialog. */
function captureDesktop(file) {
  const script = `
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $area = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $image = New-Object System.Drawing.Bitmap $area.Width, $area.Height
    [System.Drawing.Graphics]::FromImage($image).CopyFromScreen($area.Location, [System.Drawing.Point]::Empty, $area.Size)
    $image.Save('${file.replaceAll("'", "''")}')`;
  return powershell("-Command", script);
}

const app = spawn(exe, { stdio: "inherit" });
try {
  const browser = await waitFor("the app window", () =>
    chromium.connectOverCDP("http://127.0.0.1:9222"),
  );
  const page = await waitFor("the page", () => browser.contexts()[0]?.pages()[0]);
  await page.locator("#file-picker").first().setInputFiles(sample);
  const text = await waitFor("the document", () =>
    page.locator("vellum-viewer").evaluate(async (viewer) => {
      const engine = viewer.getEngine();
      if (!engine.getState().document) return "";
      return (await engine.getPageText(0)).fullText;
    }),
  );
  assert.match(text, /[가-힣]/);
  await page.screenshot({ path: path.join(shots, "windows.png") });

  let status;
  page
    .evaluate(async () => {
      const response = await fetch("/native/save?name=a.pdf", { method: "POST", body: "x" });
      return response.status;
    })
    .then(
      (value) => (status = value),
      (error) => (status = error),
    );
  await answerSaveDialog();
  assert.equal(
    await waitFor("the app's answer after cancelling", () => status),
    204,
    "closing the dialog must not be an error",
  );
  assert.deepEqual(readdirSync(folder), []);

  // Type a name without its file type: Windows has to add exactly ".pdf".
  await page.evaluate(
    (bytes) => {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
      link.download = "보고서.pdf";
      document.body.append(link);
      link.click();
    },
    [...readFileSync(sample)],
  );
  await answerSaveDialog(path.join(folder, "saved"));
  await waitFor("the saved file", () => readdirSync(folder).some((f) => !f.startsWith(".")));
  assert.deepEqual(readdirSync(folder), ["saved.pdf"]);
  assert.deepEqual(readFileSync(path.join(folder, "saved.pdf")), readFileSync(sample));
  console.log("Windows app: opened, cancelled and saved.");
} catch (error) {
  // Where the dialog saves when it did not take the typed folder.
  const documents = path.join(homedir(), "Documents");
  if (existsSync(documents)) console.error("Documents:", readdirSync(documents));
  await captureDesktop(path.join(shots, "failure.png")).catch(console.error);
  throw error;
} finally {
  app.kill();
}
