//! Built-in ECMA-376 table style presets (`TableStyleLight1-21`, `TableStyleMedium1-28`,
//! `TableStyleDark1-11`) (#3873).

use std::collections::BTreeMap;

use crate::xlsx::colors::{DEFAULT_THEME_SLOTS, apply_tint};
use crate::xlsx::table_presets_medium::medium_preset;
use crate::xlsx::types::{XlsxBorderSide, XlsxCellBorders};
use crate::xlsx::types_extra::{XlsxDxfStyle, XlsxTableStyle};

#[derive(Clone, Copy)]
pub(crate) struct Shade(pub usize, pub f64);

pub(crate) const LIGHT: Shade = Shade(0, 0.0);
pub(crate) const DARK: Shade = Shade(1, 0.0);
pub(crate) const GRAY: Shade = Shade(0, -0.15);
pub(crate) const DEEP_GRAY: Shade = Shade(0, -0.35);

pub(crate) fn paint(ts: &[String], shade: Shade) -> String {
    let base = ts
        .get(shade.0)
        .map(String::as_str)
        .or_else(|| DEFAULT_THEME_SLOTS.get(shade.0).copied())
        .unwrap_or("#000000");
    if shade.1 == 0.0 {
        base.to_string()
    } else {
        apply_tint(base, shade.1)
    }
}

pub(crate) fn side(style: &str, color: String) -> XlsxBorderSide {
    XlsxBorderSide {
        style: style.to_string(),
        color: Some(color),
    }
}

pub(crate) fn boxed(l: &XlsxBorderSide) -> XlsxCellBorders {
    XlsxCellBorders {
        left: Some(l.clone()),
        right: Some(l.clone()),
        top: Some(l.clone()),
        bottom: Some(l.clone()),
        ..Default::default()
    }
}

pub(crate) fn dxf(
    bold: bool,
    color: Option<String>,
    fill: Option<String>,
    borders: Option<XlsxCellBorders>,
) -> XlsxDxfStyle {
    XlsxDxfStyle {
        bold: bold.then_some(true),
        color,
        fill,
        borders,
        ..Default::default()
    }
}

pub(crate) fn put(m: &mut BTreeMap<String, XlsxDxfStyle>, k: &str, v: XlsxDxfStyle) {
    m.insert(k.to_string(), v);
}

pub(crate) fn put_stripes(m: &mut BTreeMap<String, XlsxDxfStyle>, v: XlsxDxfStyle) {
    put(m, "firstRowStripe", v.clone());
    put(m, "firstColumnStripe", v);
}

pub(crate) fn put_edges(m: &mut BTreeMap<String, XlsxDxfStyle>, v: XlsxDxfStyle) {
    put(m, "firstColumn", v.clone());
    put(m, "lastColumn", v);
}

pub(crate) fn b_top(s: XlsxBorderSide) -> XlsxCellBorders {
    XlsxCellBorders {
        top: Some(s),
        ..Default::default()
    }
}
pub(crate) fn b_bottom(s: XlsxBorderSide) -> XlsxCellBorders {
    XlsxCellBorders {
        bottom: Some(s),
        ..Default::default()
    }
}
fn b_left(s: XlsxBorderSide) -> XlsxCellBorders {
    XlsxCellBorders {
        left: Some(s),
        ..Default::default()
    }
}
fn b_right(s: XlsxBorderSide) -> XlsxCellBorders {
    XlsxCellBorders {
        right: Some(s),
        ..Default::default()
    }
}

fn open_light(
    ts: &[String],
    text: Shade,
    rule: Shade,
    stripe: Shade,
) -> BTreeMap<String, XlsxDxfStyle> {
    let c = paint(ts, text);
    let l = side("thin", paint(ts, rule));
    let mut m = BTreeMap::new();
    let tb = XlsxCellBorders {
        top: Some(l.clone()),
        bottom: Some(l.clone()),
        ..Default::default()
    };
    put(
        &mut m,
        "wholeTable",
        dxf(false, Some(c.clone()), None, Some(tb)),
    );
    put(
        &mut m,
        "headerRow",
        dxf(true, Some(c.clone()), None, Some(b_bottom(l.clone()))),
    );
    put(
        &mut m,
        "totalRow",
        dxf(true, Some(c.clone()), None, Some(b_top(l))),
    );
    put_edges(&mut m, dxf(true, Some(c), None, None));
    put_stripes(&mut m, dxf(false, None, Some(paint(ts, stripe)), None));
    m
}

fn outlined_light(ts: &[String], main: Shade) -> BTreeMap<String, XlsxDxfStyle> {
    let (c, mc) = (paint(ts, DARK), paint(ts, main));
    let l = side("thin", mc.clone());
    let mut m = BTreeMap::new();
    put(
        &mut m,
        "wholeTable",
        dxf(false, Some(c.clone()), None, Some(boxed(&l))),
    );
    put(
        &mut m,
        "headerRow",
        dxf(true, Some(paint(ts, LIGHT)), Some(mc.clone()), None),
    );
    put(
        &mut m,
        "totalRow",
        dxf(true, Some(c.clone()), None, Some(b_top(side("double", mc)))),
    );
    put_edges(&mut m, dxf(true, Some(c), None, None));
    let rr = dxf(false, None, None, Some(b_top(l.clone())));
    let cr = dxf(false, None, None, Some(b_left(l)));
    put(&mut m, "firstRowStripe", rr.clone());
    put(&mut m, "secondRowStripe", rr);
    put(&mut m, "firstColumnStripe", cr.clone());
    put(&mut m, "secondColumnStripe", cr);
    m
}

fn gridded_light(ts: &[String], main: Shade, stripe: Shade) -> BTreeMap<String, XlsxDxfStyle> {
    let (c, mc) = (paint(ts, DARK), paint(ts, main));
    let l = side("thin", mc.clone());
    let mut b = boxed(&l);
    b.vertical = Some(l.clone());
    b.horizontal = Some(l);
    let mut m = BTreeMap::new();
    put(
        &mut m,
        "wholeTable",
        dxf(false, Some(c.clone()), None, Some(b)),
    );
    put(
        &mut m,
        "headerRow",
        dxf(
            true,
            Some(c.clone()),
            None,
            Some(b_bottom(side("medium", mc.clone()))),
        ),
    );
    put(
        &mut m,
        "totalRow",
        dxf(true, Some(c.clone()), None, Some(b_top(side("double", mc)))),
    );
    put_edges(&mut m, dxf(true, Some(c), None, None));
    put_stripes(&mut m, dxf(false, None, Some(paint(ts, stripe)), None));
    m
}

fn solid_dark(
    ts: &[String],
    body: Shade,
    total: Shade,
    accent: Shade,
) -> BTreeMap<String, XlsxDxfStyle> {
    let c = paint(ts, LIGHT);
    let l = side("medium", c.clone());
    let ef = paint(ts, accent);
    let mut m = BTreeMap::new();
    put(
        &mut m,
        "wholeTable",
        dxf(false, Some(c.clone()), Some(paint(ts, body)), None),
    );
    put(
        &mut m,
        "headerRow",
        dxf(
            true,
            Some(c.clone()),
            Some(paint(ts, DARK)),
            Some(b_bottom(l.clone())),
        ),
    );
    put(
        &mut m,
        "totalRow",
        dxf(
            true,
            Some(c.clone()),
            Some(paint(ts, total)),
            Some(b_top(l.clone())),
        ),
    );
    put(
        &mut m,
        "firstColumn",
        dxf(
            true,
            Some(c.clone()),
            Some(ef.clone()),
            Some(b_right(l.clone())),
        ),
    );
    put(
        &mut m,
        "lastColumn",
        dxf(true, Some(c), Some(ef.clone()), Some(b_left(l))),
    );
    put_stripes(&mut m, dxf(false, None, Some(ef), None));
    m
}

fn tinted_dark(
    ts: &[String],
    header: Shade,
    body: Shade,
    stripe: Shade,
) -> BTreeMap<String, XlsxDxfStyle> {
    let dk = paint(ts, DARK);
    let strong = dxf(true, Some(dk.clone()), None, None);
    let mut m = BTreeMap::new();
    put(
        &mut m,
        "wholeTable",
        dxf(false, None, Some(paint(ts, body)), None),
    );
    put(
        &mut m,
        "headerRow",
        dxf(false, Some(paint(ts, LIGHT)), Some(paint(ts, header)), None),
    );
    put(
        &mut m,
        "totalRow",
        XlsxDxfStyle {
            borders: Some(b_top(side("double", dk))),
            ..strong.clone()
        },
    );
    put_edges(&mut m, strong);
    put_stripes(&mut m, dxf(false, None, Some(paint(ts, stripe)), None));
    m
}

pub(crate) fn accent_slot(n: usize) -> Option<usize> {
    let step = (n - 1) % 7;
    (step != 0).then_some(step + 3)
}

#[must_use]
pub fn resolve_preset_table_style(name: &str, ts: &[String]) -> Option<XlsxTableStyle> {
    let rest = name
        .get(..10)
        .filter(|p| p.eq_ignore_ascii_case("tablestyle"))
        .map(|_| &name[10..])?;
    let (family, num_str) = if rest.len() > 5 && rest[..5].eq_ignore_ascii_case("light") {
        ("light", &rest[5..])
    } else if rest.len() > 6 && rest[..6].eq_ignore_ascii_case("medium") {
        ("medium", &rest[6..])
    } else if rest.len() > 4 && rest[..4].eq_ignore_ascii_case("dark") {
        ("dark", &rest[4..])
    } else {
        return None;
    };
    let n: usize = num_str.parse().ok()?;
    if n == 0 {
        return None;
    }
    let elements = match family {
        "light" if n <= 21 => match accent_slot(n) {
            None if n <= 7 => open_light(ts, DARK, DARK, GRAY),
            Some(a) if n <= 7 => open_light(ts, Shade(a, -0.25), Shade(a, 0.0), Shade(a, 0.8)),
            None if n <= 14 => outlined_light(ts, DARK),
            Some(a) if n <= 14 => outlined_light(ts, Shade(a, 0.0)),
            None => gridded_light(ts, DARK, GRAY),
            Some(a) => gridded_light(ts, Shade(a, 0.0), Shade(a, 0.8)),
        },
        "medium" if n <= 28 => medium_preset(n, ts),
        "dark" if n <= 11 => {
            if n == 1 {
                solid_dark(ts, Shade(1, 0.45), Shade(1, 0.15), Shade(1, 0.25))
            } else if n <= 7 {
                let a = n + 2;
                solid_dark(ts, Shade(a, 0.0), Shade(a, -0.5), Shade(a, -0.25))
            } else if n == 8 {
                tinted_dark(ts, DARK, GRAY, DEEP_GRAY)
            } else {
                let a = 4 + (n - 9) * 2;
                tinted_dark(ts, Shade(a + 1, 0.0), Shade(a, 0.8), Shade(a, 0.6))
            }
        }
        _ => return None,
    };
    Some(XlsxTableStyle {
        elements,
        stripe_sizes: BTreeMap::new(),
    })
}
