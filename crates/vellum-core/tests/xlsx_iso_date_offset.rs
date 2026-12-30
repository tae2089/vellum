use vellum_core::xlsx::numfmt_elapsed::parse_iso_date_to_serial;

#[test]
fn iso_date_offsets_convert_to_the_corresponding_utc_serial() {
    let examples = [
        ("2024-01-01T09:00:00+09:00", "2024-01-01T00:00:00Z"),
        ("2024-01-01T00:30:00+09:00", "2023-12-31T15:30:00Z"),
        ("2024-01-31T22:45:00.1234-03:30", "2024-02-01T02:15:00.123Z"),
        ("2024-01-01T09:00+00:00", "2024-01-01T09:00Z"),
        ("2024-01-01T09:00-00:00", "2024-01-01T09:00Z"),
        ("2024-01-01T14:00:00+14:00", "2024-01-01"),
        ("2024-01-01T09:00:00", "2024-01-01T09:00:00Z"),
        ("1900-03-01T00:00:00+01:00", "1900-02-28T23:00:00Z"),
        ("1900-02-28T23:00:00-01:00", "1900-03-01T00:00:00Z"),
        ("1904-01-01T00:00:00+01:00", "1903-12-31T23:00:00Z"),
    ];
    for date1904 in [false, true] {
        for (input, utc) in examples {
            let control = parse_iso_date_to_serial(utc, date1904);
            assert!(control.is_some(), "{utc}");
            assert_eq!(
                parse_iso_date_to_serial(input, date1904),
                control,
                "{input}, date1904={date1904}",
            );
        }
    }
}

#[test]
fn iso_date_rejects_invalid_offsets() {
    let invalid = [
        "2024-01-01T09:00:00+14:01",
        "2024-01-01T09:00:00-24:00",
        "2024-01-01T09:00:00+09:60",
        "2024-01-01T09:00:00+09",
        "2024-01-01T09:00:00+0900",
        "2024-01-01T09:00:00+9:00",
        "2024-01-01T09:00:00+09:00Z",
        "2024-01-01+09:00",
    ];
    for input in invalid {
        assert_eq!(parse_iso_date_to_serial(input, false), None, "{input}");
    }
}

#[test]
fn iso_date_serial_uses_the_selected_epoch() {
    for (date1904, ancient, modern) in [(false, -678_255.0, 45_292.0), (true, -679_716.0, 43_830.0)]
    {
        assert_eq!(
            parse_iso_date_to_serial("0043-01-01T01:00:00+01:01", date1904),
            Some(ancient + 1439.0 / 1440.0),
        );
        assert_eq!(
            parse_iso_date_to_serial("2024-01-01T09:00:00+09:00", date1904),
            Some(modern),
        );
    }
}
