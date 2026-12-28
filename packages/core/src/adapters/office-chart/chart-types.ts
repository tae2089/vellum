import type { ChartFrame, ChartOutline } from "./chart-frame.js";
import type { ChartTextAppearance } from "./chart-text-appearance.js";
import type { ChartConnector } from "./connector-lines.js";
import type { ChartDataLabels } from "./data-labels.js";
import type { ChartExtras } from "./extras/index.js";
import type { ChartLineAppearance } from "./line-appearance.js";
import type { ChartMajorTickMark } from "./major-tick-marks.js";
import type { ManualChartLayout } from "./manual-layout.js";

export type OoxmlChartType = "bar" | "line" | "area" | "scatter" | "pie" | "unsupported";

export interface OoxmlChartAxis {
  /** Explicit axis minimum bound (`c:scaling > c:min`). */
  min?: number;
  /** Explicit axis maximum bound (`c:scaling > c:max`). */
  max?: number;
  /** Axis title (`c:title`). */
  title?: string;
  /** OOXML axis number/date format code (`c:numFmt formatCode="..."`). */
  numFmt?: string;
  dateAxis?: true;
  /** Suppresses axis tick labels without deleting the axis line. */
  tickLblPos?: "none";
  /** Axis scaling direction (`c:scaling > c:orientation`). */
  orientation?: "minMax" | "maxMin";
  /** Where the perpendicular scale intersects this axis. */
  crosses?: "autoZero" | "min" | "max";
  crossesAt?: number;
  crossBetween?: "between" | "midCat";
  logBase?: number;
  majorUnit?: number;
  majorGridlines?: true;
  majorTickMark?: ChartMajorTickMark;
  displayUnit?: number;
  deleted?: true;
  tickLblSkip?: number;
  tickLabelRotation?: number;
}

export interface OoxmlChartSeries {
  name: string;
  order?: number;
  index?: number;
  categories: string[];
  categoryLevels?: string[][];
  values: number[];
  /** Per-series plot type for combo charts (`c:barChart` + `c:lineChart`) (#1027). */
  seriesType?: OoxmlChartType;
  /** Clustered bar plot overlap percentage (`c:overlap`, −100 to 100). */
  barOverlap?: number;
  upDownBars?: import("./plots/up-down-bars.js").ChartUpDownBars;
  scatterStyle?: import("./plots/scatter.js").ChartScatterStyle;
  areaGrouping?: "standard" | "stacked" | "percentStacked";
  gapWidth?: number;
  barOutline?: ChartOutline;
  pointOutlines?: Readonly<Record<number, ChartOutline>>;
  explosion?: number;
  pointExplosions?: Readonly<Record<number, number>>;
  /** Value axis binding (`"primary"` or `"secondary"`) for combo charts (#1599). */
  axis?: "primary" | "secondary";
  /** X values and numeric axis reference for scatter charts. */
  xValues?: number[];
  scatterXId?: string;
  /** Explicit series fill/line color (`c:ser > c:spPr`) (#1601). */
  color?: string;
  schemeColor?: string;
  schemeColorXml?: string;
  styleColor?: string;
  noFill?: true;
  noStyleEffects?: true;
  lineAppearance?: ChartLineAppearance;
  connector?: ChartConnector;
  negativeFillColor?: string;
  varyColors?: true;
  pointPalette?: readonly (string | undefined)[];
  /** Explicit per-point fill colors (`c:ser > c:dPt`) keyed by point index (#1600). */
  pointColors?: Record<number, string>;
  /** Whether data value labels (`c:dLbls > c:showVal`) are enabled (#1600, #1601). */
  showVal?: boolean;
  dataLabels?: ChartDataLabels;
  /** Number format code for values (`c:val` cache/literal `c:formatCode`) (#1601). */
  valueFormatCode?: string;
  /** Number/date format code for categories (`c:cat` cache/literal `c:formatCode`) (#1601). */
  categoryFormatCode?: string;
}

export interface OoxmlChart {
  titleRuns?: import("./chart-title.js").ChartTitleRun[][];
  extras?: ChartExtras;
  type: OoxmlChartType;
  title?: string;
  firstSliceAngle?: number;
  styleId?: number;
  styleSurface?: {
    background: string;
    foreground?: string;
    plotBackground?: string;
    effects?: import("./style-effects.js").ChartStyleEffects;
    walls3D?: import("./style-effects.js").Chart3DWallsPalette;
  };
  surface3D?: import("./style-effects.js").Chart3DSurface;
  displayBlanksAs?: "gap" | "span" | "zero";
  /** Horizontal/vertical bar direction (`bar` or `col`) and grouping (`clustered`, `stacked`, etc.). */
  barDir?: string;
  grouping?: string;
  /** Direct plot type name when `type === "unsupported"` (e.g. `doughnutChart`, `areaChart`, `scatterChart`, `limitExceeded`). */
  unsupportedType?: string;
  /** True when at least one series is bound to a secondary value axis (#1599). */
  hasSecondaryAxis?: boolean;
  /** False when `<c:chart>` omits `<c:legend>` or sets `<c:delete val="1"/>` (#1602). */
  showLegend?: boolean;
  /** Legend position code (`b`, `t`, `l`, `r`, `tr`) when present. */
  legendPos?: string;
  legendLayout?: ManualChartLayout;
  plotLayout?: ManualChartLayout;
  frame?: ChartFrame;
  plotFrame?: ChartFrame;
  textAppearance?: ChartTextAppearance;
  deletedLegendEntries?: number[];
  /** True when workbook/chart uses the 1904 Excel date epoch (`c:date1904`). */
  date1904?: boolean;
  /** Parsed category/date axis metadata (#1601). */
  catAxis?: OoxmlChartAxis;
  /** Parsed primary value axis metadata (#1601). */
  valAxis?: OoxmlChartAxis;
  /** Parsed secondary value axis metadata (#1601). */
  secondaryValAxis?: OoxmlChartAxis;
  scatterXAxis?: OoxmlChartAxis;
  scatterXAxes?: ReadonlyMap<string, OoxmlChartAxis>;
  /** Non-fatal warnings emitted while parsing this chart (e.g. data limit exceeded, #1390). */
  warnings?: string[];
  omittedPlots?: string[];
  omittedFeatures?: string[];
  series: OoxmlChartSeries[];
}
