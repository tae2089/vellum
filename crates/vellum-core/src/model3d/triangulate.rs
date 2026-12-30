//! Dominant-plane projection and ear-clipping triangulation for concave 3D polygons (#867, #3934).

fn orient_2d(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

fn point_in_tri_2d(p: [f64; 2], a: [f64; 2], b: [f64; 2], c: [f64; 2], eps: f64) -> bool {
    orient_2d(a, b, p) >= -eps && orient_2d(b, c, p) >= -eps && orient_2d(c, a, p) >= -eps
}

fn polygon_eps(pts2d: &[[f64; 2]]) -> f64 {
    let (mut min_x, mut max_x) = (f64::INFINITY, f64::NEG_INFINITY);
    let (mut min_y, mut max_y) = (f64::INFINITY, f64::NEG_INFINITY);
    for p in pts2d {
        min_x = min_x.min(p[0]);
        max_x = max_x.max(p[0]);
        min_y = min_y.min(p[1]);
        max_y = max_y.max(p[1]);
    }
    let scale = (max_x - min_x).max(max_y - min_y).max(1e-6);
    (scale * scale * 1e-12).max(1e-24)
}

fn project_polygon_to_2d(points: &[[f64; 3]]) -> Vec<[f64; 2]> {
    let n = points.len();
    let mut nx = 0.0_f64;
    let mut ny = 0.0_f64;
    let mut nz = 0.0_f64;
    for i in 0..n {
        let a = points[i];
        let b = points[(i + 1) % n];
        nx += (a[1] - b[1]) * (a[2] + b[2]);
        ny += (a[2] - b[2]) * (a[0] + b[0]);
        nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    let ax = nx.abs();
    let ay = ny.abs();
    let az = nz.abs();
    if az >= ax && az >= ay {
        points.iter().map(|p| [p[0], p[1]]).collect()
    } else if ax >= ay {
        points.iter().map(|p| [p[1], p[2]]).collect()
    } else {
        points.iter().map(|p| [p[0], p[2]]).collect()
    }
}

fn is_ear_vertex(pts2d: &[[f64; 2]], ring: &[usize], pos: usize, eps: f64) -> bool {
    let len = ring.len();
    let prev_i = ring[(pos + len - 1) % len];
    let curr_i = ring[pos];
    let next_i = ring[(pos + 1) % len];
    let a = pts2d[prev_i];
    let b = pts2d[curr_i];
    let c = pts2d[next_i];
    if orient_2d(a, b, c) <= eps {
        return false;
    }
    for &idx in ring {
        if idx == prev_i || idx == curr_i || idx == next_i {
            continue;
        }
        if point_in_tri_2d(pts2d[idx], a, b, c, eps) {
            return false;
        }
    }
    true
}

fn is_convex_polygon_2d(pts2d: &[[f64; 2]], eps: f64) -> bool {
    let n = pts2d.len();
    let mut sign = 0_i8;
    for i in 0..n {
        let a = pts2d[i];
        let b = pts2d[(i + 1) % n];
        let c = pts2d[(i + 2) % n];
        let cross = orient_2d(a, b, c);
        if cross.abs() <= eps {
            continue;
        }
        let cur = if cross > 0.0 { 1_i8 } else { -1_i8 };
        if sign == 0 {
            sign = cur;
        } else if sign != cur {
            return false;
        }
    }
    true
}

fn polygon_signed_area_2d(pts2d: &[[f64; 2]]) -> f64 {
    let n = pts2d.len();
    let mut area = 0.0_f64;
    for i in 0..n {
        let a = pts2d[i];
        let b = pts2d[(i + 1) % n];
        area += a[0] * b[1] - b[0] * a[1];
    }
    area
}

/// Projects a 3D polygon onto its dominant axis plane and triangulates it with ear clipping (#867).
#[must_use]
pub fn triangulate_polygon_3d(points: &[[f64; 3]]) -> Vec<[usize; 3]> {
    let n = points.len();
    if n < 3 {
        return Vec::new();
    }
    if n == 3 {
        return vec![[0, 1, 2]];
    }
    let pts2d = project_polygon_to_2d(points);
    let eps = polygon_eps(&pts2d);
    if is_convex_polygon_2d(&pts2d, eps) {
        return (1..(n - 1)).map(|i| [0, i, i + 1]).collect();
    }
    let mut ring: Vec<usize> = (0..n).collect();
    if polygon_signed_area_2d(&pts2d) < 0.0 {
        ring.reverse();
    }
    let mut out = Vec::with_capacity(n - 2);
    let mut guard = n * n + 10;
    while ring.len() > 3 && guard > 0 {
        guard -= 1;
        let Some(ear_pos) = (0..ring.len()).find(|&pos| is_ear_vertex(&pts2d, &ring, pos, eps))
        else {
            break;
        };
        let len = ring.len();
        let prev_i = ring[(ear_pos + len - 1) % len];
        let curr_i = ring[ear_pos];
        let next_i = ring[(ear_pos + 1) % len];
        out.push([prev_i, curr_i, next_i]);
        ring.remove(ear_pos);
    }
    if ring.len() == 3 {
        out.push([ring[0], ring[1], ring[2]]);
    }
    out
}
