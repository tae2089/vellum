use std::collections::HashMap;

use vellum_core::xlsx::numfmt::format_xlsx_number_val;

#[test]
fn formats_wide_variable_denominators_and_preserves_short_and_fixed_formats() {
    let custom = HashMap::from([
        (164, "# ????/????".into()),
        (165, "# ??????/??????".into()),
        (166, "# ??/16".into()),
        (167, "# ?/???".into()),
        (168, format!("?/{}", "?".repeat(29))),
    ]);
    for (value, style, expected) in [
        (1.0 / 1001.0, 164, "1/1001"),
        (1.0 / 104_729.0, 165, "1/104729"),
        (std::f64::consts::SQRT_2 - 1.0, 164, "3363/8119"),
        (0.5, 167, "1/2"),
        (0.2, 166, "3/16"),
        (1.0 / 1_000_000_007.0, 168, "1/1000000007"),
    ] {
        let result = format_xlsx_number_val(value, Some(style), &custom, false, &[]);
        assert_eq!(result.text, expected, "value {value}, style {style}");
    }
}
