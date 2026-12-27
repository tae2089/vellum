export interface MeasurementUiMessages {
  measurementScaleLabel?: string;
  measurementOverlayLabel?: string;
  measurementScaleMatch?: string;
  measurementScaleMismatch?: string;
  measurementScaleUnset?: string;
  measurementScaleMismatchNotice?: string;
  measurementScaleUnsetNotice?: string;
  measurementScaleIncompatibleUnitNotice?: string;
  measurementScaleInvalidNotice?: string;
}

export const measurementKoUi: Required<MeasurementUiMessages> = {
  measurementScaleLabel: "축척",
  measurementOverlayLabel: "측정 오버레이",
  measurementScaleMatch: "기준 축척 일치",
  measurementScaleMismatch: "기준 축척 불일치",
  measurementScaleUnset: "기준 축척 미설정",
  measurementScaleMismatchNotice:
    "저장된 축척이 현재 기준 축척과 다릅니다. 원본 측정값은 자동으로 다시 계산되지 않습니다.",
  measurementScaleUnsetNotice:
    "현재 도면의 기준 축척이 설정되지 않았습니다. 저장된 측정값의 원본 축척을 유지합니다.",
  measurementScaleIncompatibleUnitNotice:
    "저장된 단위와 현재 기준 단위가 서로 변환할 수 없습니다. 원본 측정값은 자동으로 다시 계산되지 않습니다.",
  measurementScaleInvalidNotice:
    "저장된 축척 정보가 유효하지 않아 현재 기준 축척과 비교할 수 없습니다.",
};

export const measurementEnUi: Required<MeasurementUiMessages> = {
  measurementScaleLabel: "Scale",
  measurementOverlayLabel: "Measurement Overlay",
  measurementScaleMatch: "Matches reference scale",
  measurementScaleMismatch: "Differs from reference scale",
  measurementScaleUnset: "Reference scale unset",
  measurementScaleMismatchNotice:
    "Stored scale differs from the current reference scale. Original measurement values are not recalculated automatically.",
  measurementScaleUnsetNotice:
    "No reference scale is set for this drawing. Stored measurement values keep their original scale.",
  measurementScaleIncompatibleUnitNotice:
    "Stored unit cannot be converted to the current reference unit. Original measurement values are not recalculated automatically.",
  measurementScaleInvalidNotice:
    "Stored scale metadata is invalid and cannot be compared with the current reference scale.",
};
