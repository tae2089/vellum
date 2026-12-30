//! Wavefront OBJ parser emitting flat `Mesh3dData` buffers (#3934).

use super::{
    Mesh3dData, Model3dError, Model3dLimits, assert_3d_limits, compute_bounds,
    triangulate_polygon_3d,
};

fn is_obj_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | 0x0b | 0x0c | b'\r')
}

fn skip_ws(line: &[u8], mut pos: usize) -> usize {
    while pos < line.len() && is_obj_ws(line[pos]) {
        pos += 1;
    }
    pos
}

fn read_token_end(line: &[u8], mut pos: usize) -> usize {
    while pos < line.len() && !is_obj_ws(line[pos]) {
        pos += 1;
    }
    pos
}

fn trim_end_ws(bytes: &[u8]) -> &[u8] {
    let mut end = bytes.len();
    while end > 0 && bytes[end - 1].is_ascii_whitespace() {
        end -= 1;
    }
    &bytes[..end]
}

#[allow(clippy::cast_possible_truncation)]
fn parse_obj_float(token: &[u8]) -> f32 {
    let Ok(s) = std::str::from_utf8(token) else {
        return f32::NAN;
    };
    s.parse::<f64>().map_or(f32::NAN, |v| v as f32)
}

fn parse_js_int_prefix(token: &[u8]) -> Option<i64> {
    if token.is_empty() {
        return None;
    }
    let mut idx = 0;
    let mut neg = false;
    if token[0] == b'-' {
        neg = true;
        idx = 1;
    } else if token[0] == b'+' {
        idx = 1;
    }
    let start = idx;
    while idx < token.len() && token[idx].is_ascii_digit() {
        idx += 1;
    }
    if idx == start {
        return None;
    }
    let s = std::str::from_utf8(&token[start..idx]).ok()?;
    let mag = s.parse::<i64>().ok()?;
    Some(if neg { -mag } else { mag })
}

fn parse_face_indices(
    line: &[u8],
    after_cmd: usize,
    vert_remap: &[Option<u32>],
    max_obj_face_vertices: usize,
    out: &mut Vec<u32>,
) -> Result<bool, Model3dError> {
    out.clear();
    let mut token_count = 0_usize;
    let mut pos = skip_ws(line, after_cmd);
    let vert_count_i64 = i64::try_from(vert_remap.len())
        .map_err(|_| Model3dError::open_failed("3D model vertex index overflow."))?;
    let mut valid = true;
    while pos < line.len() {
        let end = read_token_end(line, pos);
        token_count += 1;
        if token_count > max_obj_face_vertices {
            return Err(Model3dError::open_failed(format!(
                "OBJ face vertex count exceeds limit ({max_obj_face_vertices})."
            )));
        }
        let slash = line[pos..end]
            .iter()
            .position(|&b| b == b'/')
            .map(|off| pos + off);
        let num_end = slash.unwrap_or(end);
        let Some(raw) = parse_js_int_prefix(&line[pos..num_end]) else {
            valid = false;
            pos = skip_ws(line, end);
            continue;
        };
        let resolved = if raw < 0 {
            vert_count_i64 + raw
        } else {
            raw - 1
        };
        if resolved >= 0
            && resolved < vert_count_i64
            && let Ok(raw_idx) = usize::try_from(resolved)
            && let Some(&Some(idx)) = vert_remap.get(raw_idx)
        {
            out.push(idx);
        } else {
            valid = false;
        }
        pos = skip_ws(line, end);
    }
    Ok(valid && out.len() >= 3)
}

fn process_vertex_line(
    line: &[u8],
    cmd_end: usize,
    positions: &mut Vec<f32>,
    vert_remap: &mut Vec<Option<u32>>,
    indices: &[u32],
    limits: Model3dLimits,
) -> Result<(), Model3dError> {
    let mut pos = skip_ws(line, cmd_end);
    let mut coords = [0.0_f32; 3];
    for slot in &mut coords {
        if pos >= line.len() {
            vert_remap.push(None);
            return Ok(());
        }
        let end = read_token_end(line, pos);
        *slot = parse_obj_float(&line[pos..end]);
        pos = skip_ws(line, end);
    }
    if coords.iter().any(|c| !c.is_finite()) {
        vert_remap.push(None);
        return Ok(());
    }
    let next_vert = (positions.len() / 3) + 1;
    let face_count = indices.len() / 3;
    assert_3d_limits(0, next_vert, face_count, limits)?;
    let new_idx = u32::try_from(positions.len() / 3)
        .map_err(|_| Model3dError::open_failed("3D model vertex index overflow."))?;
    positions.extend_from_slice(&coords);
    vert_remap.push(Some(new_idx));
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn process_face_line(
    line: &[u8],
    cmd_end: usize,
    positions: &[f32],
    vert_remap: &[Option<u32>],
    indices: &mut Vec<u32>,
    face_buf: &mut Vec<u32>,
    poly_buf: &mut Vec<[f64; 3]>,
    limits: Model3dLimits,
) -> Result<(), Model3dError> {
    let vert_count = positions.len() / 3;
    let ok = parse_face_indices(
        line,
        cmd_end,
        vert_remap,
        limits.max_obj_face_vertices,
        face_buf,
    )?;
    if !ok {
        return Ok(());
    }
    let base_faces = indices.len() / 3;
    assert_3d_limits(0, vert_count, base_faces + (face_buf.len() - 2), limits)?;
    if face_buf.len() == 3 {
        indices.push(face_buf[0]);
        indices.push(face_buf[1]);
        indices.push(face_buf[2]);
        return Ok(());
    }
    poly_buf.clear();
    poly_buf.reserve(face_buf.len());
    for &vi in face_buf.iter() {
        let base = (vi as usize) * 3;
        poly_buf.push([
            f64::from(positions[base]),
            f64::from(positions[base + 1]),
            f64::from(positions[base + 2]),
        ]);
    }
    for [ti, tj, tk] in triangulate_polygon_3d(poly_buf) {
        assert_3d_limits(0, vert_count, (indices.len() / 3) + 1, limits)?;
        indices.push(face_buf[ti]);
        indices.push(face_buf[tj]);
        indices.push(face_buf[tk]);
    }
    Ok(())
}

fn process_obj_line(
    line: &[u8],
    positions: &mut Vec<f32>,
    vert_remap: &mut Vec<Option<u32>>,
    indices: &mut Vec<u32>,
    face_buf: &mut Vec<u32>,
    poly_buf: &mut Vec<[f64; 3]>,
    limits: Model3dLimits,
) -> Result<(), Model3dError> {
    let start = skip_ws(line, 0);
    if start >= line.len() || line[start] == b'#' {
        return Ok(());
    }
    let cmd_end = read_token_end(line, start);
    if cmd_end - start != 1 {
        return Ok(());
    }
    match line[start] {
        b'v' => process_vertex_line(line, cmd_end, positions, vert_remap, indices, limits),
        b'f' => process_face_line(
            line, cmd_end, positions, vert_remap, indices, face_buf, poly_buf, limits,
        ),
        _ => Ok(()),
    }
}

/// Parses Wavefront `.obj` vertices and ear-clipped triangulated faces directly from bytes (#744, #867, #1301, #1503).
pub fn parse_obj_mesh(bytes: &[u8], limits: Model3dLimits) -> Result<Mesh3dData, Model3dError> {
    assert_3d_limits(bytes.len(), 0, 0, limits)?;
    let mut positions = Vec::new();
    let mut vert_remap = Vec::new();
    let mut indices = Vec::new();
    let mut face_buf = Vec::new();
    let mut poly_buf = Vec::new();
    let mut pending: Vec<u8> = Vec::new();
    let mut byte_total = 0_usize;
    let mut pos = 0_usize;

    while pos <= bytes.len() {
        let nl = bytes[pos..]
            .iter()
            .position(|&b| b == b'\n')
            .map(|off| pos + off);
        let raw_end = nl.unwrap_or(bytes.len());
        let line_end = if raw_end > pos && bytes[raw_end - 1] == b'\r' {
            raw_end - 1
        } else {
            raw_end
        };
        let delta = (raw_end - pos) + usize::from(nl.is_some());
        byte_total = byte_total.saturating_add(delta);
        assert_3d_limits(byte_total, 0, 0, limits)?;
        let raw = &bytes[pos..line_end];
        let trimmed = trim_end_ws(raw);
        if let Some(without_slash) = trimmed.strip_suffix(b"\\") {
            pending.extend_from_slice(without_slash);
            pending.push(b' ');
            assert_3d_limits(pending.len(), 0, 0, limits)?;
        } else if pending.is_empty() {
            process_obj_line(
                raw,
                &mut positions,
                &mut vert_remap,
                &mut indices,
                &mut face_buf,
                &mut poly_buf,
                limits,
            )?;
        } else {
            pending.extend_from_slice(raw);
            process_obj_line(
                &pending,
                &mut positions,
                &mut vert_remap,
                &mut indices,
                &mut face_buf,
                &mut poly_buf,
                limits,
            )?;
            pending.clear();
        }
        match nl {
            Some(at) => pos = at + 1,
            None => break,
        }
    }
    if !pending.is_empty() {
        process_obj_line(
            &pending,
            &mut positions,
            &mut vert_remap,
            &mut indices,
            &mut face_buf,
            &mut poly_buf,
            limits,
        )?;
    }

    let (center, radius) = compute_bounds(&positions);
    Ok(Mesh3dData {
        positions,
        indices,
        face_colors: None,
        center,
        radius,
    })
}
