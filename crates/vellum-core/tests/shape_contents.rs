//! Review notes on shape annotations survive XFDF and the JSON store (#2466).

use vellum_core::{Annotation, export_xfdf, import_xfdf_with_report};

const SHAPES: &str = r#"<xfdf><annots>
  <square page="0" name="sq" rect="100,500,200,550"><contents>Review &amp; this</contents></square>
  <square page="0" name="cl" style="cloudy" rect="100,400,200,450"><contents>cloud note</contents></square>
  <line page="0" name="ln" rect="100,300,200,350" start="100,300" end="200,350"><contents>line note</contents></line>
  <polygon page="0" name="pg" rect="100,200,200,250"><vertices>100,200;200,200;150,250</vertices><contents>area note</contents></polygon>
</annots></xfdf>"#;

fn contents(items: &[Annotation]) -> Vec<Option<&str>> {
    items.iter().map(|a| a.contents.as_deref()).collect()
}

#[test]
fn issue_2466_shape_notes_round_trip_through_xfdf() {
    let report = import_xfdf_with_report(SHAPES).expect("import");
    assert_eq!(report.dropped_contents_count, 0);
    let expected = vec![
        Some("Review & this"),
        Some("cloud note"),
        Some("line note"),
        Some("area note"),
    ];
    assert_eq!(contents(&report.annotations), expected);

    let exported = export_xfdf(&report.annotations);
    assert!(exported.contains("<contents>Review &amp; this</contents></square>"));
    let again = import_xfdf_with_report(&exported).expect("re-import");
    assert_eq!(contents(&again.annotations), expected);
}

#[test]
fn issue_2466_store_json_keeps_the_note_and_allows_its_absence() {
    let json = r#"{"id":"a","pageIndex":0,"rect":{"x":0.1,"y":0.1,"width":0.2,"height":0.1},"color":{"r":1,"g":2,"b":3,"a":255},"author":null,"createdAt":null,"contents":"memo","kind":{"type":"rectangle","stroke_width":1.0,"fill":null}}"#;
    let annotation: Annotation = serde_json::from_str(json).expect("parse");
    assert_eq!(annotation.contents.as_deref(), Some("memo"));
    assert!(
        serde_json::to_string(&annotation)
            .expect("write")
            .contains(r#""contents":"memo""#)
    );

    let without: Annotation =
        serde_json::from_str(&json.replace(r#""contents":"memo","#, "")).expect("old shape");
    assert_eq!(without.contents, None);
    assert!(
        !serde_json::to_string(&without)
            .expect("write")
            .contains("contents")
    );
}
