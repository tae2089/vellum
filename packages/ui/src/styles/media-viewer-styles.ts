import { css } from "lit";

export const mediaViewerStyles = css`
  :host {
    display: block;
    font: 12px/1.45 system-ui, -apple-system, sans-serif;
    background: #1e293b;
    color: #e2e8f0;
    border: 1px solid #334155;
    border-radius: 10px;
    padding: 12px;
    box-sizing: border-box;
  }
  .stage {
    width: 100%;
    height: 200px;
    background: #020617;
    border-radius: 8px;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 10px;
    position: relative;
  }
  video {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
  }
  .waveform-wrap {
    position: relative;
    height: 58px;
    background: #0f172a;
    border: 1px solid #334155;
    border-radius: 6px;
    margin-bottom: 8px;
    overflow: hidden;
  }
  canvas.wave {
    width: 100%;
    height: 100%;
    display: block;
  }
  .marker {
    position: absolute;
    top: 0;
    bottom: 0;
    opacity: 0.32;
    pointer-events: none;
  }
  .playhead {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    background: #f8fafc;
    pointer-events: none;
  }
  .controls {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 10px;
  }
  input[type="range"] {
    flex: 1;
    accent-color: #38bdf8;
  }
  button {
    background: #0f172a;
    color: #e2e8f0;
    border: 1px solid #475569;
    border-radius: 6px;
    padding: 4px 10px;
    font-size: 12px;
    cursor: pointer;
  }
  button.primary {
    background: #0284c7;
    border-color: #38bdf8;
    color: #fff;
  }
  .time {
    font-family: monospace;
    color: #94a3b8;
    white-space: nowrap;
  }
  .notes {
    display: grid;
    gap: 6px;
    max-height: 130px;
    overflow-y: auto;
    margin-bottom: 8px;
  }
  .note-row {
    background: #0f172a;
    border-left: 3px solid #38bdf8;
    border-radius: 5px;
    padding: 6px 8px;
    font-size: 11.5px;
  }
  .mention {
    display: inline-block;
    background: #1e3a8a;
    color: #bfdbfe;
    padding: 0 5px;
    border-radius: 999px;
    font-size: 10px;
    margin-right: 4px;
  }
  .note-form {
    display: flex;
    gap: 6px;
  }
  input[type="text"] {
    flex: 1;
    background: #0f172a;
    color: #e2e8f0;
    border: 1px solid #475569;
    border-radius: 6px;
    padding: 5px 8px;
    font-size: 12px;
  }
`;
