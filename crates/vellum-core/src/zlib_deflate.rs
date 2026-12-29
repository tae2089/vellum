//! Pure-Rust synchronous RFC 1950 (zlib) + RFC 1951 (DEFLATE) encoder (LZ77 + fixed Huffman).
//! Zero external dependencies, zero `unsafe`.

const LENGTH_BASE: [usize; 29] = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
];
const LENGTH_EXTRA: [u8; 29] = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE: [usize; 30] = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
    2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA: [u8; 30] = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13,
    13,
];

/// Computes the RFC 1950 Adler-32 checksum of `data`.
#[must_use]
pub fn adler32(data: &[u8]) -> u32 {
    let mut a: u32 = 1;
    let mut b: u32 = 0;
    for &byte in data {
        a = (a + u32::from(byte)) % 65_521;
        b = (b + a) % 65_521;
    }
    (b << 16) | a
}

struct LsbBitWriter {
    out: Vec<u8>,
    buf: u32,
    count: u8,
}

impl LsbBitWriter {
    fn new(capacity: usize) -> Self {
        Self {
            out: Vec::with_capacity(capacity),
            buf: 0,
            count: 0,
        }
    }

    fn write(&mut self, val: u32, bits: u8) {
        self.buf |= val << self.count;
        self.count += bits;
        while self.count >= 8 {
            self.out.push((self.buf & 0xff) as u8);
            self.buf >>= 8;
            self.count -= 8;
        }
    }

    fn write_rev(&mut self, val: u32, bits: u8) {
        let mut rev = 0u32;
        for i in 0..bits {
            rev = (rev << 1) | ((val >> i) & 1);
        }
        self.write(rev, bits);
    }

    fn finish(mut self) -> Vec<u8> {
        if self.count > 0 {
            self.out.push((self.buf & 0xff) as u8);
        }
        self.out
    }
}

fn write_literal(bw: &mut LsbBitWriter, sym: u32) {
    if sym <= 143 {
        bw.write_rev(0x30 + sym, 8);
    } else if sym <= 255 {
        bw.write_rev(0x190 + (sym - 144), 9);
    } else if sym <= 279 {
        bw.write_rev(sym - 256, 7);
    } else {
        bw.write_rev(0xc0 + (sym - 280), 8);
    }
}

fn write_match(bw: &mut LsbBitWriter, length: usize, dist: usize) {
    let mut len_idx = LENGTH_BASE.len() - 1;
    while len_idx > 0 && LENGTH_BASE[len_idx] > length {
        len_idx -= 1;
    }
    write_literal(bw, 257 + u32::try_from(len_idx).unwrap_or(0));
    let le = LENGTH_EXTRA[len_idx];
    if le > 0 {
        bw.write(
            u32::try_from(length - LENGTH_BASE[len_idx]).unwrap_or(0),
            le,
        );
    }
    let mut dist_idx = DIST_BASE.len() - 1;
    while dist_idx > 0 && DIST_BASE[dist_idx] > dist {
        dist_idx -= 1;
    }
    bw.write_rev(u32::try_from(dist_idx).unwrap_or(0), 5);
    let de = DIST_EXTRA[dist_idx];
    if de > 0 {
        bw.write(u32::try_from(dist - DIST_BASE[dist_idx]).unwrap_or(0), de);
    }
}

fn find_best_match(
    data: &[u8],
    pos: usize,
    head: &mut [i32],
    hash: usize,
) -> Option<(usize, usize)> {
    let prev = head[hash];
    head[hash] = i32::try_from(pos).unwrap_or(i32::MAX);
    if prev < 0 {
        return None;
    }
    let prev_idx = usize::try_from(prev).ok()?;
    let dist = pos.checked_sub(prev_idx)?;
    if dist == 0 || dist > 32_768 {
        return None;
    }
    let max_len = (data.len() - pos).min(258);
    let mut len = 0usize;
    while len < max_len && data[prev_idx + len] == data[pos + len] {
        len += 1;
    }
    (len >= 3).then_some((len, dist))
}

/// Compresses `data` into an RFC 1950 zlib stream using LZ77 and fixed Huffman codes.
#[must_use]
pub fn zlib_deflate(data: &[u8]) -> Vec<u8> {
    let mut bw = LsbBitWriter::new(data.len() / 2 + 16);
    bw.write(1, 1); // BFINAL = 1
    bw.write(1, 2); // BTYPE = 01 (fixed Huffman)

    let mut head = vec![-1i32; 16_384];
    let mut pos = 0usize;
    while pos < data.len() {
        if pos + 2 < data.len() {
            let h = ((usize::from(data[pos]) << 6)
                ^ (usize::from(data[pos + 1]) << 3)
                ^ usize::from(data[pos + 2]))
                & 0x3fff;
            if let Some((len, dist)) = find_best_match(data, pos, &mut head, h) {
                write_match(&mut bw, len, dist);
                pos += len;
                continue;
            }
        }
        write_literal(&mut bw, u32::from(data[pos]));
        pos += 1;
    }
    write_literal(&mut bw, 256); // EOB

    let deflated = bw.finish();
    let checksum = adler32(data).to_be_bytes();
    let mut out = Vec::with_capacity(2 + deflated.len() + 4);
    out.push(0x78);
    out.push(0x9c);
    out.extend_from_slice(&deflated);
    out.extend_from_slice(&checksum);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::zlib_inflate::zlib_inflate;

    #[test]
    fn roundtrips_empty_short_repetitive_and_binary() {
        let cases: &[&[u8]] = &[
            b"",
            b"BT /F1 12 Tf (hello) Tj ET",
            b"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            &[
                0, 1, 2, 255, 254, 128, 0, 1, 2, 255, 254, 128, 42, 42, 42, 42, 42,
            ],
        ];
        for case in cases {
            let compressed = zlib_deflate(case);
            let inflated = zlib_inflate(&compressed, 1024 * 1024).expect("inflate succeeds");
            assert_eq!(inflated.as_slice(), *case);
        }
    }
}
