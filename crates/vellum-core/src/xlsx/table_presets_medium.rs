//! Built-in ECMA-376 Medium table style presets (`TableStyleMedium1-28`) (#3873).

use std::collections::BTreeMap;

use crate::xlsx::table_presets::{
    DARK, DEEP_GRAY, GRAY, LIGHT, Shade, accent_slot, b_bottom, b_top, boxed, dxf, paint, put,
    put_edges, put_stripes, side,
};
use crate::xlsx::types::XlsxCellBorders;
use crate::xlsx::types_extra::XlsxDxfStyle;

fn ruled_medium(
    ts: &[String],
    main: Shade,
    rule: Shade,
    stripe: Shade,
) -> BTreeMap<String, XlsxDxfStyle> {
    let (c, mc) = (paint(ts, DARK), paint(ts, main));
    let l = side("thin", paint(ts, rule));
    let mut b = boxed(&l);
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
        dxf(true, Some(paint(ts, LIGHT)), Some(mc.clone()), None),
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

fn block_medium(
    ts: &[String],
    main: Shade,
    body: Shade,
    stripe: Shade,
) -> BTreeMap<String, XlsxDxfStyle> {
    let w = paint(ts, LIGHT);
    let l = side("thin", w.clone());
    let strong = dxf(true, Some(w.clone()), Some(paint(ts, main)), None);
    let mut m = BTreeMap::new();
    let grid = XlsxCellBorders {
        vertical: Some(l.clone()),
        horizontal: Some(l),
        ..Default::default()
    };
    put(
        &mut m,
        "wholeTable",
        dxf(
            false,
            Some(paint(ts, DARK)),
            Some(paint(ts, body)),
            Some(grid),
        ),
    );
    put(
        &mut m,
        "headerRow",
        XlsxDxfStyle {
            borders: Some(b_bottom(side("thick", w.clone()))),
            ..strong.clone()
        },
    );
    put(
        &mut m,
        "totalRow",
        XlsxDxfStyle {
            borders: Some(b_top(side("thick", w))),
            ..strong.clone()
        },
    );
    put_edges(&mut m, strong);
    put_stripes(&mut m, dxf(false, None, Some(paint(ts, stripe)), None));
    m
}

fn framed_medium(ts: &[String], main: Shade, gridded: bool) -> BTreeMap<String, XlsxDxfStyle> {
    let dk = paint(ts, DARK);
    let heavy = side("medium", dk.clone());
    let l = side("thin", dk.clone());
    let strong = dxf(true, Some(paint(ts, LIGHT)), Some(paint(ts, main)), None);
    let mut b = XlsxCellBorders {
        top: Some(heavy.clone()),
        bottom: Some(heavy.clone()),
        ..Default::default()
    };
    if gridded {
        b.left = Some(l.clone());
        b.right = Some(l.clone());
        b.vertical = Some(l.clone());
        b.horizontal = Some(l);
    }
    let mut m = BTreeMap::new();
    put(
        &mut m,
        "wholeTable",
        dxf(false, Some(dk.clone()), None, Some(b)),
    );
    put(
        &mut m,
        "headerRow",
        XlsxDxfStyle {
            borders: Some(b_bottom(heavy)),
            ..strong.clone()
        },
    );
    put(
        &mut m,
        "totalRow",
        dxf(false, None, None, Some(b_top(side("double", dk)))),
    );
    put_edges(&mut m, strong);
    put_stripes(&mut m, dxf(false, None, Some(paint(ts, GRAY)), None));
    m
}

fn gridded_medium(
    ts: &[String],
    body: Shade,
    rule: Shade,
    total: Shade,
    stripe: Shade,
) -> BTreeMap<String, XlsxDxfStyle> {
    let c = paint(ts, DARK);
    let l = side("thin", paint(ts, rule));
    let mut b = boxed(&l);
    b.vertical = Some(l.clone());
    b.horizontal = Some(l);
    let mut m = BTreeMap::new();
    put(
        &mut m,
        "wholeTable",
        dxf(false, Some(c.clone()), Some(paint(ts, body)), Some(b)),
    );
    put(&mut m, "headerRow", dxf(true, Some(c.clone()), None, None));
    put(
        &mut m,
        "totalRow",
        dxf(
            true,
            Some(c.clone()),
            None,
            Some(b_top(side("medium", paint(ts, total)))),
        ),
    );
    put_edges(&mut m, dxf(true, Some(c), None, None));
    put_stripes(&mut m, dxf(false, None, Some(paint(ts, stripe)), None));
    m
}

pub(crate) fn medium_preset(n: usize, ts: &[String]) -> BTreeMap<String, XlsxDxfStyle> {
    let accent = accent_slot(n);
    let main = accent.map_or(DARK, |a| Shade(a, 0.0));
    let body = accent.map_or(GRAY, |a| Shade(a, 0.8));
    let deep = accent.map_or(DEEP_GRAY, |a| Shade(a, 0.6));
    let rule = accent.map_or(DARK, |a| Shade(a, 0.4));
    if n <= 7 {
        ruled_medium(ts, main, rule, body)
    } else if n <= 14 {
        block_medium(ts, main, body, deep)
    } else if n <= 21 {
        framed_medium(ts, main, accent.is_none())
    } else {
        gridded_medium(ts, body, rule, main, deep)
    }
}
