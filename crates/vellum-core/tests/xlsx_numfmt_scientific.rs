use std::collections::HashMap;

use vellum_core::xlsx::numfmt::format_xlsx_number;

#[test]
fn scientific_formats_apply_only_active_scale_tokens() {
    for (value, code, shown) in [
        ("0.12", "0.0E+00%", "1.2E+01%"),
        ("0.12", r#"0.0E+00"%""#, "1.2E-01%"),
        ("0.12", r"0.0E+00\%", "1.2E-01%"),
        ("0.12", "0.0E+00", "1.2E-01"),
        ("0.12", "%0.0E+00,", "%1.2E-02"),
        ("1234", "0.0E+00,", "1.2E+00"),
        ("1234", r#"0.0E+00,",""#, "1.2E+00,"),
        ("1234", r#"0.0E+00",""#, "1.2E+03,"),
        ("1234000000", "##0.0,,E-000", "1.2E003"),
        ("-0.12", "0.0E+00%;(0.0E+00%)", "(1.2E+01%)"),
        ("1e308", "0.0E+00%", "1.0E+310%"),
        ("0", "0.0E+00%", "0.0E+00%"),
        ("0.12", r#"[DBNum1]0.0E+00% "100""#, "一.二E+一% 100"),
        ("1234", r#"[DBNum1]0.0E+00,",""#, "一.二E+〇,"),
    ] {
        let formats = HashMap::from([(164, code.to_string())]);
        assert_eq!(
            format_xlsx_number(value, Some(164), &formats, false, &[]).text,
            shown,
            "{value} with {code}",
        );
    }
}
