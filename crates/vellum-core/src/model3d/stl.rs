//! Binary and ASCII STL parser emitting flat `Mesh3dData` buffers (#3934).

use super::{Mesh3dData, Model3dError, Model3dLimits, assert_3d_limits, compute_bounds};

fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn contains_ascii_word_ci(haystack: &[u8], needle_lower: &[u8]) -> bool {
    let nlen = needle_lower.len();
    if nlen == 0 || haystack.len() < nlen {
        return false;
    }
    let mut i = 0;
    while i + nlen <= haystack.len() {
        let before_ok = i == 0 || !is_word_byte(haystack[i - 1]);
        let after_ok = i + nlen == haystack.len() || !is_word_byte(haystack[i + nlen]);
        if before_ok
            && after_ok
            && haystack[i..i + nlen]
                .iter()
                .zip(needle_lower)
                .all(|(a, b)| a.to_ascii_lowercase() == *b)
        {
            return true;
        }
        i += 1;
    }
    false
}

fn looks_like_ascii_stl(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(512)];
    let trimmed = head
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .map_or(&[][..], |start| &head[start..]);
    if trimmed.len() < 5
        || !trimmed[..5]
            .iter()
            .zip(b"solid")
            .all(|(a, b)| a.to_ascii_lowercase() == *b)
    {
        return false;
    }
    contains_ascii_word_ci(head, b"facet") || contains_ascii_word_ci(head, b"endsolid")
}

fn read_f32_le(bytes: &[u8], offset: usize) -> f32 {
    f32::from_le_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ])
}

fn parse_binary_stl(bytes: &[u8], limits: Model3dLimits) -> Result<Mesh3dData, Model3dError> {
    let tri_count = u32::from_le_bytes([bytes[80], bytes[81], bytes[82], bytes[83]]) as usize;
    assert_3d_limits(bytes.len(), tri_count.saturating_mul(3), tri_count, limits)?;
    let mut positions = Vec::with_capacity(tri_count.saturating_mul(9));
    let mut indices = Vec::with_capacity(tri_count.saturating_mul(3));
    let mut vert_count = 0_u32;
    for (face_count, i) in (0..tri_count).enumerate() {
        let Some(off) = i.checked_mul(50).and_then(|v| v.checked_add(84)) else {
            break;
        };
        if off.saturating_add(50) > bytes.len() {
            break;
        }
        assert_3d_limits(0, (vert_count as usize) + 3, face_count + 1, limits)?;
        let base = vert_count;
        for v in 0..3 {
            let p = off + 12 + v * 12;
            positions.push(read_f32_le(bytes, p));
            positions.push(read_f32_le(bytes, p + 4));
            positions.push(read_f32_le(bytes, p + 8));
        }
        indices.push(base);
        indices.push(base + 1);
        indices.push(base + 2);
        vert_count += 3;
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

fn is_ascii_float_byte(b: u8) -> bool {
    b.is_ascii_digit() || matches!(b, b'-' | b'+' | b'.' | b'e' | b'E')
}

fn skip_ascii_ws(line: &[u8], mut pos: usize) -> usize {
    while pos < line.len() && line[pos].is_ascii_whitespace() {
        pos += 1;
    }
    pos
}

#[allow(clippy::cast_possible_truncation)]
fn scan_number_token(line: &[u8], start: usize) -> Option<(f32, usize)> {
    let mut end = start;
    while end < line.len() && is_ascii_float_byte(line[end]) {
        end += 1;
    }
    if end == start {
        return None;
    }
    let s = std::str::from_utf8(&line[start..end]).ok()?;
    let val = s.parse::<f64>().map_or(f32::NAN, |v| v as f32);
    Some((val, end))
}

fn parse_ascii_stl_line(
    line: &[u8],
    positions: &mut Vec<f32>,
    indices: &mut Vec<u32>,
    limits: Model3dLimits,
) -> Result<(), Model3dError> {
    if line.len() < 6 {
        return Ok(());
    }
    let mut pos = 0;
    while pos + 6 <= line.len() {
        let before_ok = pos == 0 || !is_word_byte(line[pos - 1]);
        let is_vertex = before_ok
            && line[pos..pos + 6]
                .iter()
                .zip(b"vertex")
                .all(|(a, b)| a.to_ascii_lowercase() == *b);
        if !is_vertex {
            pos += 1;
            continue;
        }
        let mut cursor = pos + 6;
        let ws_end = skip_ascii_ws(line, cursor);
        if ws_end == cursor {
            pos += 6;
            continue;
        }
        cursor = ws_end;
        let Some((x, next_x)) = scan_number_token(line, cursor) else {
            pos += 6;
            continue;
        };
        let y_start = skip_ascii_ws(line, next_x);
        if y_start == next_x {
            pos = next_x;
            continue;
        }
        let Some((y, next_y)) = scan_number_token(line, y_start) else {
            pos = y_start;
            continue;
        };
        let z_start = skip_ascii_ws(line, next_y);
        if z_start == next_y {
            pos = next_y;
            continue;
        }
        let Some((z, next_z)) = scan_number_token(line, z_start) else {
            pos = z_start;
            continue;
        };
        let next_vert = (positions.len() / 3) + 1;
        let face_count = indices.len() / 3;
        assert_3d_limits(0, next_vert, face_count, limits)?;
        positions.push(x);
        positions.push(y);
        positions.push(z);
        if next_vert.is_multiple_of(3) {
            assert_3d_limits(0, next_vert, face_count + 1, limits)?;
            let base = u32::try_from(next_vert - 3)
                .map_err(|_| Model3dError::open_failed("3D model vertex index overflow."))?;
            indices.push(base);
            indices.push(base + 1);
            indices.push(base + 2);
        }
        pos = next_z;
    }
    Ok(())
}

fn parse_ascii_stl(bytes: &[u8], limits: Model3dLimits) -> Result<Mesh3dData, Model3dError> {
    assert_3d_limits(bytes.len(), 0, 0, limits)?;
    let mut positions = Vec::new();
    let mut indices = Vec::new();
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
        parse_ascii_stl_line(&bytes[pos..line_end], &mut positions, &mut indices, limits)?;
        match nl {
            Some(at) => pos = at + 1,
            None => break,
        }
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

/// Parses ASCII or binary `.stl` triangle meshes while enforcing byte, vertex, and face limits (#744, #1301, #1504).
pub fn parse_stl_mesh(bytes: &[u8], limits: Model3dLimits) -> Result<Mesh3dData, Model3dError> {
    assert_3d_limits(bytes.len(), 0, 0, limits)?;
    if bytes.len() >= 84 {
        let is_ascii = looks_like_ascii_stl(bytes);
        let tri_count = u32::from_le_bytes([bytes[80], bytes[81], bytes[82], bytes[83]]) as usize;
        let expected = tri_count.saturating_mul(50).saturating_add(84);
        if !is_ascii {
            // Reject spoofed huge triangle counts via limit error before claiming truncation (#1301).
            assert_3d_limits(bytes.len(), tri_count.saturating_mul(3), tri_count, limits)?;
            if bytes.len() < expected {
                return Err(Model3dError::open_failed(format!(
                    "Corrupted or truncated binary STL file (expected {expected} bytes, got {}).",
                    bytes.len()
                )));
            }
            return parse_binary_stl(bytes, limits);
        }
        if expected == bytes.len() && tri_count > 0 {
            return parse_binary_stl(bytes, limits);
        }
    }
    parse_ascii_stl(bytes, limits)
}
