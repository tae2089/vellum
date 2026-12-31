import { html, nothing, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";

export interface StyledSelectOption {
  value: string;
  label: string;
}

export interface StyledSelectProps {
  displayLabel: string;
  value: string;
  options: ReadonlyArray<StyledSelectOption>;
  ariaLabel: string;
  onChange: (e: Event) => void;
  wrapClass?: string;
  selectClass?: string;
  name?: string;
  dataFilter?: string;
  dataAction?: string;
  disabled?: boolean;
  title?: string | typeof nothing;
  ariaDescribedby?: string | typeof nothing;
  useLive?: boolean;
}

export function renderStyledSelect(opts: StyledSelectProps): TemplateResult {
  const selectValue = opts.useLive ? live(opts.value) : opts.value;
  return html`
    <span class="hwp-select-wrap ${opts.wrapClass ?? ""}" ?data-disabled=${Boolean(opts.disabled)}>
      <span class="hwp-select-label" aria-hidden="true">${opts.displayLabel}</span>
      <svg
        class="hwp-select-chevron"
        aria-hidden="true"
        viewBox="0 0 12 12"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M3 4.5 6 7.5 9 4.5" />
      </svg>
      <select
        class="hwp-select ${opts.selectClass ?? ""}"
        name=${opts.name ?? nothing}
        data-filter=${opts.dataFilter ?? nothing}
        data-action=${opts.dataAction ?? nothing}
        ?disabled=${Boolean(opts.disabled)}
        title=${opts.title ?? nothing}
        aria-describedby=${opts.ariaDescribedby ?? nothing}
        aria-label=${opts.ariaLabel}
        .value=${selectValue}
        @change=${opts.onChange}
      >
        ${opts.options.map(
          (opt) => html`
            <option value=${opt.value} ?selected=${opt.value === opts.value}>${opt.label}</option>
          `,
        )}
      </select>
    </span>
  `;
}
