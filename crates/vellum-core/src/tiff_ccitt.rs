//! Pure-Rust CCITT T.4 (Group 3 1D/2D) and T.6 (Group 4 2D MMR) bilevel fax decoder.
//! Exact parity with `packages/core/src/adapters/tiff-ccitt.ts`.

#[rustfmt::skip]
const WHITE_CODES: &[(u16, u8, i16)] = &[
    (0x35,8,0),(0x7,6,1),(0x7,4,2),(0x8,4,3),(0xb,4,4),(0xc,4,5),(0xe,4,6),(0xf,4,7),
    (0x13,5,8),(0x14,5,9),(0x7,5,10),(0x8,5,11),(0x8,6,12),(0x3,6,13),(0x34,6,14),(0x35,6,15),
    (0x2a,6,16),(0x2b,6,17),(0x27,7,18),(0xc,7,19),(0x8,7,20),(0x17,7,21),(0x3,7,22),(0x4,7,23),
    (0x28,7,24),(0x2b,7,25),(0x13,7,26),(0x24,7,27),(0x18,7,28),(0x2,8,29),(0x3,8,30),(0x1a,8,31),
    (0x1b,8,32),(0x12,8,33),(0x13,8,34),(0x14,8,35),(0x15,8,36),(0x16,8,37),(0x17,8,38),(0x28,8,39),
    (0x29,8,40),(0x2a,8,41),(0x2b,8,42),(0x2c,8,43),(0x2d,8,44),(0x4,8,45),(0x5,8,46),(0xa,8,47),
    (0xb,8,48),(0x52,8,49),(0x53,8,50),(0x54,8,51),(0x55,8,52),(0x24,8,53),(0x25,8,54),(0x58,8,55),
    (0x59,8,56),(0x5a,8,57),(0x5b,8,58),(0x4a,8,59),(0x4b,8,60),(0x32,8,61),(0x33,8,62),(0x34,8,63),
    (0x1b,5,64),(0x12,5,128),(0x17,6,192),(0x37,7,256),(0x36,8,320),(0x37,8,384),(0x64,8,448),(0x65,8,512),
    (0x68,8,576),(0x67,8,640),(0xcc,9,704),(0xcd,9,768),(0xd2,9,832),(0xd3,9,896),(0xd4,9,960),(0xd5,9,1024),
    (0xd6,9,1088),(0xd7,9,1152),(0xd8,9,1216),(0xd9,9,1280),(0xda,9,1344),(0xdb,9,1408),(0x98,9,1472),(0x99,9,1536),
    (0x9a,9,1600),(0x18,6,1664),(0x9b,9,1728),(0x8,11,1792),(0xc,11,1856),(0xd,11,1920),(0x12,12,1984),(0x13,12,2048),
    (0x14,12,2112),(0x15,12,2176),(0x16,12,2240),(0x17,12,2304),(0x1c,12,2368),(0x1d,12,2432),(0x1e,12,2496),(0x1f,12,2560),
    (0x1,12,-1),
];

#[rustfmt::skip]
const BLACK_CODES: &[(u16, u8, i16)] = &[
    (0x37,10,0),(0x2,3,1),(0x3,2,2),(0x2,2,3),(0x3,3,4),(0x3,4,5),(0x2,4,6),(0x3,5,7),
    (0x5,6,8),(0x4,6,9),(0x4,7,10),(0x5,7,11),(0x7,7,12),(0x4,8,13),(0x7,8,14),(0x18,9,15),
    (0x17,10,16),(0x18,10,17),(0x8,10,18),(0x67,11,19),(0x68,11,20),(0x6c,11,21),(0x37,11,22),(0x28,11,23),
    (0x17,11,24),(0x18,11,25),(0xca,12,26),(0xcb,12,27),(0xcc,12,28),(0xcd,12,29),(0x68,12,30),(0x69,12,31),
    (0x6a,12,32),(0x6b,12,33),(0xd2,12,34),(0xd3,12,35),(0xd4,12,36),(0xd5,12,37),(0xd6,12,38),(0xd7,12,39),
    (0x6c,12,40),(0x6d,12,41),(0xda,12,42),(0xdb,12,43),(0x54,12,44),(0x55,12,45),(0x56,12,46),(0x57,12,47),
    (0x64,12,48),(0x65,12,49),(0x52,12,50),(0x53,12,51),(0x24,12,52),(0x37,12,53),(0x38,12,54),(0x27,12,55),
    (0x28,12,56),(0x58,12,57),(0x59,12,58),(0x2b,12,59),(0x2c,12,60),(0x5a,12,61),(0x66,12,62),(0x67,12,63),
    (0xf,10,64),(0xc8,12,128),(0xc9,12,192),(0x5b,12,256),(0x33,12,320),(0x34,12,384),(0x35,12,448),(0x6c,13,512),
    (0x6d,13,576),(0x4a,13,640),(0x4b,13,704),(0x4c,13,768),(0x4d,13,832),(0x72,13,896),(0x73,13,960),(0x74,13,1024),
    (0x75,13,1088),(0x76,13,1152),(0x77,13,1216),(0x52,13,1280),(0x53,13,1344),(0x54,13,1408),(0x55,13,1472),(0x5a,13,1536),
    (0x5b,13,1600),(0x64,13,1664),(0x65,13,1728),(0x8,11,1792),(0xc,11,1856),(0xd,11,1920),(0x12,12,1984),(0x13,12,2048),
    (0x14,12,2112),(0x15,12,2176),(0x16,12,2240),(0x17,12,2304),(0x1c,12,2368),(0x1d,12,2432),(0x1e,12,2496),(0x1f,12,2560),
    (0x1,12,-1),
];

#[rustfmt::skip]
const MODE_CODES: &[(u16, u8, i16)] = &[
    (0x1,1,2),(0x1,3,1),(0x1,4,0),(0x3,3,3),(0x2,3,4),(0x3,6,5),(0x2,6,6),(0x3,7,7),(0x2,7,8),(0x1,12,-1),
];

const VERTICAL_DELTAS: [isize; 9] = [0, 0, 0, 1, -1, 2, -2, 3, -3];

#[derive(Clone, Copy)]
struct TrieNode {
    val: i16,
    has_val: bool,
    z: u16,
    o: u16,
}

fn build_trie(table: &[(u16, u8, i16)]) -> Vec<TrieNode> {
    let mut nodes = vec![TrieNode {
        val: 0,
        has_val: false,
        z: 0,
        o: 0,
    }];
    for &(bits, len, val) in table {
        let mut idx = 0usize;
        for i in (0..len).rev() {
            let bit = (bits >> i) & 1;
            let next = if bit == 0 { nodes[idx].z } else { nodes[idx].o };
            if next == 0 {
                let new_idx = u16::try_from(nodes.len()).unwrap_or(0);
                nodes.push(TrieNode {
                    val: 0,
                    has_val: false,
                    z: 0,
                    o: 0,
                });
                if bit == 0 {
                    nodes[idx].z = new_idx;
                } else {
                    nodes[idx].o = new_idx;
                }
                idx = usize::from(new_idx);
            } else {
                idx = usize::from(next);
            }
        }
        nodes[idx].val = val;
        nodes[idx].has_val = true;
    }
    nodes
}

struct BitReader<'a> {
    src: &'a [u8],
    pos: usize,
    end: usize,
}

impl BitReader<'_> {
    fn read_bit(&mut self) -> i8 {
        if self.pos >= self.end {
            return -1;
        }
        let b = self.src.get(self.pos >> 3).copied().unwrap_or(0);
        let bit = (b >> (7 - (self.pos & 7))) & 1;
        self.pos += 1;
        i8::try_from(bit).unwrap_or(-1)
    }

    fn decode_trie(&mut self, trie: &[TrieNode]) -> Result<i16, &'static str> {
        let mut idx = 0usize;
        loop {
            let bit = self.read_bit();
            if bit < 0 {
                return Ok(-1);
            }
            let next = if bit == 0 { trie[idx].z } else { trie[idx].o };
            if next == 0 {
                return Err("corrupt CCITT fax bitstream");
            }
            idx = usize::from(next);
            if trie[idx].has_val {
                return Ok(trie[idx].val);
            }
        }
    }

    fn read_run_length(
        &mut self,
        white: &[TrieNode],
        black: &[TrieNode],
        is_white: bool,
    ) -> Result<i32, &'static str> {
        let trie = if is_white { white } else { black };
        let mut total = 0i32;
        loop {
            let v = i32::from(self.decode_trie(trie)?);
            if v < 0 {
                return Ok(v);
            }
            total += v;
            if v < 64 {
                return Ok(total);
            }
        }
    }

    fn seek_eol(&mut self) {
        let mut zeros = 0usize;
        while self.pos < self.end {
            let bit = self.read_bit();
            if bit == 0 {
                zeros += 1;
            } else if bit == 1 && zeros >= 11 {
                break;
            } else {
                zeros = 0;
            }
        }
    }
}

fn find_next_change(ref_line: &[u8], start: usize, width: usize, target_color: u8) -> usize {
    let mut idx = start;
    while idx < width && ref_line[idx] == target_color {
        idx += 1;
    }
    idx
}

fn pack_bilevel(line: &[u8], width: usize, out: &mut [u8], row_off: usize) {
    for (x, &px) in line.iter().enumerate().take(width) {
        if px != 0 {
            out[row_off + (x >> 3)] |= 1 << (7 - (x & 7));
        }
    }
}

fn decode_g3_line(
    r: &mut BitReader<'_>,
    cur: &mut [u8],
    width: usize,
    white: &[TrieNode],
    black: &[TrieNode],
) -> Result<(), &'static str> {
    cur.fill(0);
    let mut x = 0usize;
    let mut is_white = true;
    while x < width {
        let run = r.read_run_length(white, black, is_white)?;
        if run < 0 {
            break;
        }
        let run_u = usize::try_from(run).unwrap_or(0);
        let end = (x + run_u).min(width);
        if !is_white {
            cur[x..end].fill(1);
        }
        x = end;
        is_white = !is_white;
    }
    Ok(())
}

fn decode_g4_row(
    r: &mut BitReader<'_>,
    ref_line: &[u8],
    cur: &mut [u8],
    width: usize,
    white: &[TrieNode],
    black: &[TrieNode],
    modes: &[TrieNode],
) -> Result<(), &'static str> {
    cur.fill(0);
    let mut a0: isize = -1;
    let mut color = 0u8;
    let width_i = isize::try_from(width).unwrap_or(isize::MAX);
    while a0 < width_i && r.pos < r.end {
        let mode = r.decode_trie(modes)?;
        if mode < 0 {
            break;
        }
        let start_x = usize::try_from(a0.max(0)).unwrap_or(0);
        let b1 = if a0 < 0 && ref_line.first().copied() == Some(1) && color == 0 {
            0
        } else {
            let start = if a0 >= 0 && ref_line[start_x] != color {
                find_next_change(ref_line, start_x, width, 1 - color)
            } else {
                start_x
            };
            find_next_change(ref_line, start, width, color)
        };
        if mode == 0 {
            let b2 = find_next_change(ref_line, b1, width, 1 - color);
            if color == 1 {
                cur[start_x..b2.min(width)].fill(1);
            }
            a0 = isize::try_from(b2).unwrap_or(width_i);
        } else if mode == 1 {
            let r1 =
                usize::try_from(r.read_run_length(white, black, color == 0)?.max(0)).unwrap_or(0);
            let r2 =
                usize::try_from(r.read_run_length(white, black, color != 0)?.max(0)).unwrap_or(0);
            let e1 = (start_x + r1).min(width);
            if color == 1 {
                cur[start_x..e1].fill(1);
            }
            let e2 = (e1 + r2).min(width);
            if color == 0 {
                cur[e1..e2].fill(1);
            }
            a0 = isize::try_from(e2).unwrap_or(width_i);
        } else {
            let delta = VERTICAL_DELTAS
                .get(usize::try_from(mode).unwrap_or(0))
                .copied()
                .unwrap_or(0);
            let b1_i = isize::try_from(b1).unwrap_or(width_i);
            let a1_i = (b1_i + delta).clamp(isize::try_from(start_x).unwrap_or(0), width_i);
            let a1 = usize::try_from(a1_i).unwrap_or(width);
            if color == 1 {
                cur[start_x..a1].fill(1);
            }
            a0 = a1_i;
            color = 1 - color;
        }
    }
    Ok(())
}

/// Decodes CCITT Group 3 (`group4 = false`) or Group 4 (`group4 = true`) into packed 1-bpp bytes.
/// `flags`: bit 0 = `group4`, bit 1 = `has_eol`, bit 2 = `is_2d`.
pub fn decode_tiff_ccitt(
    src: &[u8],
    width: usize,
    height: usize,
    flags: u32,
    fill_order: u8,
) -> Result<Vec<u8>, &'static str> {
    if width == 0 || height == 0 {
        return Err("invalid CCITT dimensions");
    }
    let row_bytes = width.div_ceil(8);
    let out_len = row_bytes
        .checked_mul(height)
        .ok_or("CCITT output overflow")?;
    let owned = if fill_order == 2 {
        Some(src.iter().map(|b| b.reverse_bits()).collect::<Vec<u8>>())
    } else {
        None
    };
    let data = owned.as_deref().unwrap_or(src);
    let white = build_trie(WHITE_CODES);
    let black = build_trie(BLACK_CODES);
    let modes = build_trie(MODE_CODES);
    let group4 = (flags & 1) != 0;
    let has_eol = (flags & 2) != 0;
    let is_2d = (flags & 4) != 0;

    let mut out = vec![0u8; out_len];
    let mut r = BitReader {
        src: data,
        pos: 0,
        end: data.len().saturating_mul(8),
    };
    let mut ref_line = vec![0u8; width];
    let mut cur = vec![0u8; width];
    for y in 0..height {
        if group4 {
            decode_g4_row(&mut r, &ref_line, &mut cur, width, &white, &black, &modes)?;
        } else {
            if has_eol {
                r.seek_eol();
            } else if (r.pos & 7) != 0 {
                r.pos += 8 - (r.pos & 7);
            }
            let is_1d = !is_2d || r.read_bit() == 1;
            if is_1d {
                decode_g3_line(&mut r, &mut cur, width, &white, &black)?;
            } else {
                decode_g4_row(&mut r, &ref_line, &mut cur, width, &white, &black, &modes)?;
            }
        }
        pack_bilevel(&cur, width, &mut out, y * row_bytes);
        std::mem::swap(&mut ref_line, &mut cur);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_g3_and_g4_single_row() {
        // Group 3 1D: 2 white (0111) + 2 black (11) + 4 white (1011) = 8 px
        let g3 = [0b0111_1110u8, 0b1100_0000u8];
        let out_g3 = decode_tiff_ccitt(&g3, 8, 1, 0, 1).expect("g3");
        assert_eq!(out_g3, vec![0b0011_0000u8]);

        // Group 4: V(0) mode (1) on all-white ref -> 8 white px
        let g4 = [0b1000_0000u8];
        let out_g4 = decode_tiff_ccitt(&g4, 8, 1, 1, 1).expect("g4");
        assert_eq!(out_g4, vec![0x00]);
    }
}
