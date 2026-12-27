import { css } from "lit";

export const formBuilderStyles = css`
  :host {
    display: block;
    font-family: system-ui, -apple-system, sans-serif;
    color: #0f172a;
  }
  .panel {
    border: 1px solid #cbd5e1;
    border-radius: 8px;
    background: #ffffff;
    padding: 12px;
  }
  .header-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
  }
  h4 {
    margin: 0;
    font-size: 13px;
  }
  .palette {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 10px;
  }
  button {
    padding: 4px 8px;
    border-radius: 6px;
    border: 1px solid #cbd5e1;
    background: #f8fafc;
    color: #0f172a;
    font-size: 12px;
    cursor: pointer;
  }
  button:focus-visible {
    outline: 2px solid #1d4ed8;
    outline-offset: 2px;
  }
  button.danger {
    color: #b91c1c;
    border-color: #fecaca;
    background: #fef2f2;
  }
  .hidden-file-input {
    display: none;
  }
  .notice {
    padding: 7px 9px;
    border-radius: 6px;
    font-size: 12px;
    line-height: 1.4;
    margin-bottom: 8px;
  }
  .notice.warning {
    background: #fef3c7;
    border: 1px solid #fcd34d;
    color: #92400e;
  }
  .notice.error {
    background: #fef2f2;
    border: 1px solid #fecaca;
    color: #991b1b;
  }
  .notice.info {
    background: #eff6ff;
    border: 1px solid #bfdbfe;
    color: #1e40af;
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 10px;
  }
  .list-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    width: 100%;
    text-align: left;
    padding: 6px 8px;
    border: 1px solid #e2e8f0;
    border-radius: 6px;
    background: #ffffff;
    color: #0f172a;
    font-size: 12px;
    cursor: pointer;
  }
  .list-item[data-selected="true"] {
    border-color: #2563eb;
    background: #eff6ff;
    box-shadow: inset 3px 0 0 #2563eb;
  }
  .list-item:focus-visible {
    outline: 2px solid #1d4ed8;
    outline-offset: 2px;
  }
  .props {
    display: grid;
    gap: 8px;
    padding-top: 8px;
    border-top: 1px solid #e2e8f0;
    font-size: 12px;
  }
  .props label {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .props input[type="text"],
  .props input[type="number"] {
    padding: 5px 7px;
    border: 1px solid #cbd5e1;
    border-radius: 5px;
    font-size: 12px;
  }
  .props input[type="text"]:focus-visible,
  .props input[type="number"]:focus-visible {
    outline: 2px solid #1d4ed8;
    outline-offset: 1px;
  }
  .coords {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 6px;
  }
  .flags {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: center;
  }
  .flags label {
    flex-direction: row;
    align-items: center;
    gap: 4px;
  }
  .xfa-banner {
    padding: 8px;
    border-radius: 6px;
    background: #fef3c7;
    border: 1px solid #fcd34d;
    color: #92400e;
    font-size: 12px;
    margin-bottom: 8px;
  }
  .xfa-row {
    display: flex;
    justify-content: space-between;
    padding: 5px 8px;
    border-bottom: 1px solid #e2e8f0;
    font-size: 12px;
  }
`;
