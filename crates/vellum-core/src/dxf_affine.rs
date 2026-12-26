//! 2D affine transform math and arc/ellipse tessellation helpers for DXF block expansion.

use std::f64::consts::PI;

use crate::dxf_stream::DxfPoint;

#[derive(Debug, Clone, Copy)]
pub(crate) struct Affine2D {
    pub a: f64,
    pub b: f64,
    pub c: f64,
    pub d: f64,
    pub tx: f64,
    pub ty: f64,
}

impl Affine2D {
    pub const IDENTITY: Self = Self {
        a: 1.0,
        b: 0.0,
        c: 0.0,
        d: 1.0,
        tx: 0.0,
        ty: 0.0,
    };

    pub fn mul(self, q: Self) -> Self {
        Self {
            a: self.a * q.a + self.c * q.b,
            b: self.b * q.a + self.d * q.b,
            c: self.a * q.c + self.c * q.d,
            d: self.b * q.c + self.d * q.d,
            tx: self.a * q.tx + self.c * q.ty + self.tx,
            ty: self.b * q.tx + self.d * q.ty + self.ty,
        }
    }

    pub fn apply(self, x: f64, y: f64) -> DxfPoint {
        DxfPoint {
            x: self.a * x + self.c * y + self.tx,
            y: self.b * x + self.d * y + self.ty,
        }
    }

    pub fn from_insert(ix: f64, iy: f64, sx: f64, sy: f64, rot_deg: f64, bx: f64, by: f64) -> Self {
        let rad = rot_deg * PI / 180.0;
        let (sin, cos) = rad.sin_cos();
        let a = cos * sx;
        let b = sin * sx;
        let c = -sin * sy;
        let d = cos * sy;
        Self {
            a,
            b,
            c,
            d,
            tx: ix - (a * bx + c * by),
            ty: iy - (b * bx + d * by),
        }
    }

    pub fn is_identity(self) -> bool {
        (self.a - 1.0).abs() < 1e-9
            && self.b.abs() < 1e-9
            && self.c.abs() < 1e-9
            && (self.d - 1.0).abs() < 1e-9
            && self.tx.abs() < 1e-9
            && self.ty.abs() < 1e-9
    }
}

pub(crate) fn normalize_deg(deg: f64) -> f64 {
    let m = deg % 360.0;
    if m < 0.0 { m + 360.0 } else { m }
}

pub(crate) fn transform_angle(deg: f64, m: Affine2D) -> f64 {
    let (sin, cos) = (deg * PI / 180.0).sin_cos();
    let vx = m.a * cos + m.c * sin;
    let vy = m.b * cos + m.d * sin;
    normalize_deg(vy.atan2(vx) * 180.0 / PI)
}

pub(crate) fn tessellate_arc(
    cx: f64,
    cy: f64,
    r: f64,
    start_deg: f64,
    end_deg: f64,
    m: Affine2D,
    closed: bool,
) -> Vec<DxfPoint> {
    let sweep = if closed {
        360.0
    } else {
        let s = normalize_deg(end_deg - start_deg);
        if s == 0.0 { 360.0 } else { s }
    };
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let steps = ((sweep / 360.0) * 32.0).ceil().clamp(12.0, 64.0) as usize;
    let limit = if closed { steps } else { steps + 1 };
    let mut pts = Vec::with_capacity(limit);
    for i in 0..limit {
        #[allow(clippy::cast_precision_loss)]
        let deg = start_deg + sweep * (i as f64) / (steps as f64);
        let (sin, cos) = (deg * PI / 180.0).sin_cos();
        pts.push(m.apply(cx + r * cos, cy + r * sin));
    }
    pts
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn tessellate_ellipse(
    cx: f64,
    cy: f64,
    major_x: f64,
    major_y: f64,
    ratio: f64,
    start_param: f64,
    end_param: f64,
    m: Affine2D,
) -> (Vec<DxfPoint>, bool) {
    let minor_x = -major_y * ratio;
    let minor_y = major_x * ratio;
    let span = if end_param > start_param {
        end_param - start_param
    } else {
        PI * 2.0
    };
    let closed = (span - PI * 2.0).abs() < 1e-3;
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let steps = ((span / (PI * 2.0)) * 36.0).ceil().clamp(16.0, 64.0) as usize;
    let limit = if closed { steps } else { steps + 1 };
    let mut pts = Vec::with_capacity(limit);
    for i in 0..limit {
        #[allow(clippy::cast_precision_loss)]
        let t = start_param + span * (i as f64) / (steps as f64);
        let (sin, cos) = t.sin_cos();
        pts.push(m.apply(
            cx + major_x * cos + minor_x * sin,
            cy + major_y * cos + minor_y * sin,
        ));
    }
    (pts, closed)
}
