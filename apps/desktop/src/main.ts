import "@vellum-sdk/ui/viewer";
import { openExternalLinks, saveDownloads } from "./native-bridge";

saveDownloads();

const viewer = document.createElement("vellum-viewer");
viewer.assetsPath = "/vellum-assets";
// The viewer defaults to English and does not read the system language itself.
viewer.locale = navigator.language.toLowerCase().split("-")[0] === "ko" ? "ko" : "en";
// Wails does not connect window.print(), so the button would do nothing.
viewer.disabledElements = ["print"];
openExternalLinks(viewer);
document.body.append(viewer);
