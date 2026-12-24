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
  h4 {
    margin: 0 0 8px;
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
    font-size: 12px;
    cursor: pointer;
  }
  button.danger {
    color: #b91c1c;
    border-color: #fecaca;
    background: #fef2f2;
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
    padding: 6px 8px;
    border: 1px solid #e2e8f0;
    border-radius: 6px;
    font-size: 12px;
    cursor: pointer;
  }
  .list-item[data-selected="true"] {
    border-color: #2563eb;
    background: #eff6ff;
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
  .coords {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 6px;
  }
  .flags {
    display: flex;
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
