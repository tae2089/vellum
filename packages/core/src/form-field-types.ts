import type { NormalizedRect } from "./types.js";

export type FormFieldType = "text" | "checkbox" | "radio" | "select" | "signature" | "unknown";

export interface FormField {
  id: string;
  pageIndex: number;
  annotIndex: number;
  name: string;
  type: FormFieldType;
  rect: NormalizedRect;
  value: string;
  checked: boolean;
  options: string[];
  optionItems?: Array<{ value: string; label: string }>;
  readOnly: boolean;
  maxLength?: number;
  multiline?: boolean;
  password?: boolean;
  choiceKind?: "list" | "combo" | "editableCombo";
  multiple?: boolean;
  selectedValues?: string[];
}
