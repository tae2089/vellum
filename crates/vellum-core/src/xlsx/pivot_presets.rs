//! Pivot table style presets (Light/Medium/Dark 1..28) for XLSX cached pivot results (#2495, #3875).

use std::collections::BTreeMap;

use crate::xlsx::colors::{apply_tint, default_theme_slots};
use crate::xlsx::types::{XlsxBorderSide, XlsxCellBorders};
use crate::xlsx::types_extra::XlsxDxfStyle;

type Tone = (i32, f64);
type Rule = (&'static str, &'static str, Tone);
type BandDef = (
    &'static str,
    Option<Tone>,
    Option<Tone>,
    bool,
    &'static [Rule],
);

const W: Tone = (0, 0.0);
const K: Tone = (1, 0.0);
const G5: Tone = (0, -0.05);
const G15: Tone = (0, -0.15);
const G25: Tone = (0, -0.25);
const G35: Tone = (0, -0.35);
const G45: Tone = (0, -0.45);
const K25: Tone = (1, 0.25);
const K50: Tone = (1, 0.5);
const A0: Tone = (-1, 0.0);
const A4: Tone = (-1, 0.4);
const A6: Tone = (-1, 0.6);
const A8: Tone = (-1, 0.8);
const AD25: Tone = (-1, -0.25);
const AD50: Tone = (-1, -0.5);

fn paint(theme: &[String], accent_slot: usize, tone: Tone) -> String {
    let defaults = default_theme_slots();
    let slot = if tone.0 < 0 {
        accent_slot
    } else {
        usize::try_from(tone.0).unwrap_or(0)
    };
    let base = theme
        .get(slot)
        .or_else(|| defaults.get(slot))
        .map_or("#000000", String::as_str);
    if tone.1 == 0.0 {
        base.to_string()
    } else {
        apply_tint(base, tone.1)
    }
}

fn make_borders(theme: &[String], accent_slot: usize, rules: &[Rule]) -> Option<XlsxCellBorders> {
    if rules.is_empty() {
        return None;
    }
    let mut b = XlsxCellBorders::default();
    for &(edges, weight, tone) in rules {
        let color = paint(theme, accent_slot, tone);
        for ch in edges.chars() {
            let side = Some(XlsxBorderSide {
                style: weight.to_string(),
                color: Some(color.clone()),
            });
            match ch {
                'l' => b.left = side,
                'r' => b.right = side,
                't' => b.top = side,
                'b' => b.bottom = side,
                'h' => b.horizontal = side,
                'v' => b.vertical = side,
                _ => {}
            }
        }
    }
    Some(b)
}

#[allow(clippy::too_many_arguments)]
fn push_one(
    map: &mut BTreeMap<String, XlsxDxfStyle>,
    theme: &[String],
    accent_slot: usize,
    role: &str,
    fill: Option<Tone>,
    color: Option<Tone>,
    bold: bool,
    rules: &[Rule],
) {
    map.insert(
        role.to_string(),
        XlsxDxfStyle {
            fill: fill.map(|t| paint(theme, accent_slot, t)),
            color: color.map(|t| paint(theme, accent_slot, t)),
            bold: bold.then_some(true),
            borders: make_borders(theme, accent_slot, rules),
            ..Default::default()
        },
    );
}

fn push_bands(
    map: &mut BTreeMap<String, XlsxDxfStyle>,
    theme: &[String],
    accent_slot: usize,
    defs: &[BandDef],
) {
    for &(role, fill, color, bold, rules) in defs {
        push_one(map, theme, accent_slot, role, fill, color, bold, rules);
    }
}

#[rustfmt::skip]
#[allow(clippy::too_many_lines)]
fn body_defs(family: &str, group: usize, neutral: bool) -> &'static [BandDef] {
    match (family, group, neutral) {
        ("light", 0, true) => &[
            ("wholeTable", None, Some(K), false, &[("h", "thin", G15)]),
            ("firstColumnStripe", Some(G15), None, false, &[("lrtbvh", "thin", G35)]),
            ("firstRowStripe", Some(G15), None, false, &[("tb", "thin", G35)]),
            ("firstSubtotalRow", None, Some(K), true, &[]),
            ("secondSubtotalRow", None, Some(K50), true, &[]),
        ],
        ("light", 0, false) => &[
            ("wholeTable", None, Some(K), false, &[("h", "thin", A8)]),
            ("firstColumnStripe", Some(A8), None, false, &[("lrtbvh", "thin", A6)]),
            ("firstRowStripe", Some(A8), None, false, &[("tb", "thin", A6)]),
            ("firstSubtotalRow", None, Some(K), true, &[]),
            ("secondSubtotalRow", None, Some(A0), false, &[]),
        ],
        ("light", 1, true) => &[
            ("wholeTable", None, Some(K), false, &[("h", "thin", G15)]),
            ("firstColumnStripe", None, None, false, &[("lrtb", "thin", G45)]),
            ("firstRowStripe", None, None, false, &[("lrtb", "thin", G35)]),
            ("firstSubtotalRow", Some(G15), Some(K), true, &[("tb", "thin", G35)]),
            ("secondSubtotalRow", None, Some(K), true, &[]),
        ],
        ("light", 1, false) => &[
            ("wholeTable", None, Some(AD25), false, &[("h", "thin", A8)]),
            ("firstColumnStripe", None, None, false, &[("lrtb", "thin", A0)]),
            ("firstRowStripe", None, None, false, &[("lrtb", "thin", A6)]),
            ("firstSubtotalRow", Some(A8), Some(K), true, &[("tb", "thin", A6)]),
            ("secondSubtotalRow", None, Some(K), true, &[]),
        ],
        ("light", 2, true) => &[
            ("firstColumnStripe", Some(G15), None, false, &[("lr", "thin", G25)]),
            ("firstRowStripe", Some(G15), None, false, &[]),
            ("firstSubtotalColumn", Some(G15), None, false, &[]),
            ("firstSubtotalRow", None, Some(K), true, &[("tb", "thin", K50)]),
            ("secondSubtotalRow", None, Some(K), true, &[]),
        ],
        ("light", 2, false) => &[
            ("firstColumnStripe", Some(G15), None, false, &[("lr", "thin", G25)]),
            ("firstRowStripe", Some(G15), None, false, &[]),
            ("firstSubtotalColumn", Some(G15), None, false, &[]),
            ("firstSubtotalRow", None, Some(K), true, &[("tb", "thin", A0)]),
            ("secondSubtotalRow", None, Some(K), true, &[]),
        ],
        ("light", 3, true) => &[
            ("wholeTable", None, Some(K), false, &[("lrtbv", "thin", K50)]),
            ("firstColumnStripe", Some(G15), None, false, &[]),
            ("firstRowStripe", Some(G15), None, false, &[("tb", "thin", K50)]),
            ("firstSubtotalColumn", None, Some(K), true, &[("lr", "thin", G35)]),
            ("firstSubtotalRow", None, Some(K), true, &[]),
            ("secondSubtotalRow", None, Some(K), true, &[]),
        ],
        ("light", 3, false) => &[
            ("wholeTable", None, Some(AD25), false, &[("lrtbv", "thin", A0)]),
            ("firstColumnStripe", Some(A8), None, false, &[]),
            ("firstRowStripe", Some(A8), None, false, &[("tb", "thin", K50)]),
            ("firstSubtotalColumn", None, Some(AD25), false, &[]),
            ("firstSubtotalRow", None, Some(AD25), false, &[]),
            ("secondSubtotalRow", None, Some(AD25), false, &[]),
        ],
        ("medium", 0, true) => &[
            ("wholeTable", None, Some(K), false, &[("h", "thin", G15)]),
            ("firstColumnStripe", None, None, false, &[("lr", "thin", K50)]),
            ("firstRowStripe", None, None, false, &[("tbh", "thin", K50)]),
            ("firstSubtotalRow", Some(G35), Some(W), true, &[]),
            ("secondSubtotalRow", Some(G15), Some(K), true, &[]),
        ],
        ("medium", 0, false) => &[
            ("wholeTable", None, Some(K), false, &[("h", "thin", A8)]),
            ("firstColumnStripe", None, None, false, &[("lr", "thin", AD25)]),
            ("firstRowStripe", None, None, false, &[("tbh", "thin", AD25)]),
            ("firstSubtotalRow", Some(A4), Some(W), true, &[]),
            ("secondSubtotalRow", Some(G15), Some(K), true, &[]),
        ],
        ("medium", 1, true) => &[
            ("wholeTable", None, Some(K), false, &[]),
            ("firstColumnStripe", None, None, false, &[("lr", "medium", G15)]),
            ("firstRowStripe", None, None, false, &[("tbh", "thin", G25)]),
            ("firstSubtotalColumn", None, Some(K), true, &[("lrtb", "medium", G25)]),
            ("firstSubtotalRow", Some(G25), Some(K), true, &[]),
            ("secondSubtotalRow", None, Some(K), true, &[]),
        ],
        ("medium", 1, false) => &[
            ("wholeTable", None, Some(K), false, &[]),
            ("firstColumnStripe", None, None, false, &[("lr", "thin", A4)]),
            ("firstRowStripe", None, None, false, &[("tbh", "thin", A4)]),
            ("firstSubtotalColumn", None, Some(K), true, &[("lrtb", "medium", A6)]),
            ("firstSubtotalRow", Some(A6), Some(K), true, &[]),
            ("secondSubtotalRow", None, Some(K), true, &[]),
        ],
        ("medium", 2, true) => &[
            ("wholeTable", Some(G5), Some(K), false, &[("lrv", "thin", G15)]),
            ("firstColumnStripe", Some(G15), None, false, &[("lr", "thin", G25)]),
            ("firstRowStripe", Some(G15), None, false, &[("tb", "thin", G25)]),
            ("firstSubtotalColumn", Some(G25), Some(K), false, &[("lrt", "thin", G35)]),
            ("firstSubtotalRow", None, Some(K), true, &[("b", "thin", G25)]),
            ("secondSubtotalRow", None, Some(K50), true, &[]),
        ],
        ("medium", 2, false) => &[
            ("wholeTable", Some(A8), Some(K), false, &[("lrv", "thin", A6)]),
            ("firstColumnStripe", Some(A8), None, false, &[("lr", "thin", A6)]),
            ("firstRowStripe", Some(A8), None, false, &[("tb", "thin", A6)]),
            ("firstSubtotalColumn", Some(A6), Some(K), false, &[("lrt", "thin", A4)]),
            ("firstSubtotalRow", None, Some(K), true, &[("b", "thin", A6)]),
            ("secondSubtotalRow", None, Some(K50), true, &[]),
        ],
        ("medium", 3, true) => &[
            ("wholeTable", Some(G15), Some(K50), false, &[("v", "thin", W)]),
            ("secondColumnStripe", Some(G25), None, false, &[]),
            ("secondRowStripe", Some(G25), None, false, &[]),
            ("firstSubtotalRow", None, Some(K), true, &[]),
            ("secondSubtotalRow", None, Some(K), true, &[]),
        ],
        ("medium", 3, false) => &[
            ("wholeTable", Some(A8), Some(AD25), false, &[("v", "thin", W)]),
            ("secondColumnStripe", Some(A6), None, false, &[]),
            ("secondRowStripe", Some(A6), None, false, &[]),
            ("firstSubtotalRow", None, Some(K), true, &[]),
            ("secondSubtotalRow", None, Some(K), true, &[]),
        ],
        ("dark", 0, true) => &[
            ("wholeTable", Some(G25), Some(K), false, &[("h", "thin", G15)]),
            ("secondColumnStripe", None, None, false, &[("lr", "thin", G15)]),
            ("secondRowStripe", Some(G35), None, false, &[]),
            ("firstSubtotalRow", None, Some(K), true, &[("b", "thin", G35)]),
        ],
        ("dark", 0, false) => &[
            ("wholeTable", Some(A6), Some(K), false, &[("h", "thin", A8)]),
            ("secondColumnStripe", None, None, false, &[("lr", "thin", A8)]),
            ("secondRowStripe", Some(A4), None, false, &[]),
            ("firstSubtotalRow", None, Some(K), true, &[("b", "thin", A8)]),
        ],
        _ => &[],
    }
}

/// Resolves built-in `PivotStyle(Light|Medium|Dark)1..28` band elements (#2495).
#[must_use]
#[allow(clippy::too_many_lines)]
pub fn resolve_pivot_bands(name: &str, theme: &[String]) -> Option<BTreeMap<String, XlsxDxfStyle>> {
    let lower = name.to_ascii_lowercase();
    let (family, rest) = if let Some(r) = lower.strip_prefix("pivotstylelight") {
        ("light", r)
    } else if let Some(r) = lower.strip_prefix("pivotstylemedium") {
        ("medium", r)
    } else {
        let r = lower.strip_prefix("pivotstyledark")?;
        ("dark", r)
    };
    let num: usize = rest.parse().ok()?;
    if num == 0 || num > 28 {
        return None;
    }
    let idx = num - 1;
    let group = idx / 7;
    let shade = idx % 7;
    let neutral = shade == 0;
    let accent_slot = if neutral { 1 } else { shade + 3 };

    let mut map = BTreeMap::new();
    push_bands(
        &mut map,
        theme,
        accent_slot,
        body_defs(family, group, neutral),
    );
    let mut put =
        |role: &str, fill: Option<Tone>, color: Option<Tone>, bold: bool, rules: &[Rule]| {
            push_one(&mut map, theme, accent_slot, role, fill, color, bold, rules);
        };
    let t_line = if neutral { K50 } else { A0 };
    let acc = if neutral { K50 } else { AD25 };
    match (family, group) {
        ("light", 0) => {
            put("headerRow", None, Some(K), true, &[("tb", "thin", t_line)]);
            put(
                "totalRow",
                Some(W),
                Some(K),
                true,
                &[("tb", "thin", t_line)],
            );
        }
        ("light", 1) => {
            put(
                "headerRow",
                None,
                Some(K),
                true,
                &[("lrtb", "medium", t_line)],
            );
            put(
                "totalRow",
                None,
                Some(K),
                true,
                &[("lrtb", "medium", t_line)],
            );
        }
        ("light", 2) => {
            let (fill, rule) = if neutral { (G15, G35) } else { (A8, A4) };
            put(
                "headerRow",
                Some(fill),
                Some(K),
                true,
                &[("b", "thin", rule)],
            );
            put(
                "totalRow",
                Some(fill),
                Some(K),
                true,
                &[("t", "thin", rule)],
            );
        }
        ("light", _) => {
            let c = if neutral { K } else { AD25 };
            put(
                "headerRow",
                None,
                Some(c),
                neutral,
                &[("b", "thin", t_line)],
            );
            put("totalRow", None, Some(c), neutral, &[("t", "thin", t_line)]);
        }
        ("medium", 0) => {
            put("headerRow", Some(acc), Some(W), false, &[]);
            put("totalRow", None, Some(K), true, &[("t", "double", acc)]);
        }
        ("medium", 1) => {
            let (hfill, top) = if neutral { (K50, K) } else { (A0, acc) };
            put(
                "headerRow",
                Some(hfill),
                Some(W),
                true,
                &[("t", "medium", acc)],
            );
            put(
                "totalRow",
                None,
                Some(K),
                true,
                &[("t", "thin", top), ("b", "medium", acc)],
            );
        }
        ("medium", 2) => {
            put("headerRow", Some(K), Some(W), false, &[]);
            put("totalRow", Some(K), Some(W), false, &[]);
        }
        ("medium", _) => {
            put("headerRow", None, Some(acc), true, &[("b", "thin", W)]);
            put("totalRow", None, Some(acc), true, &[]);
        }
        ("dark", 0) => {
            let (hfill, hb) = if neutral { (K50, W) } else { (AD50, A0) };
            put(
                "headerRow",
                Some(hfill),
                Some(W),
                true,
                &[("b", "thin", hb)],
            );
            put("totalRow", Some(hfill), Some(W), true, &[]);
        }
        ("dark", 1 | 2) => {
            let fill = if group == 1 { K25 } else { K };
            put("headerRow", Some(fill), Some(W), true, &[]);
            put("totalRow", Some(fill), Some(W), true, &[]);
        }
        ("dark", _) => {
            put("headerRow", Some(acc), None, false, &[("b", "medium", W)]);
            put("totalRow", None, Some(W), true, &[("t", "medium", W)]);
        }
        _ => {}
    }
    Some(map)
}
