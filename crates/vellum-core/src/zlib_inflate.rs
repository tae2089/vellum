//! Minimal pure-Rust RFC 1950 (zlib) + RFC 1951 (DEFLATE) inflate & PNG row predictor (#956).
//! Zero external dependencies, zero `unsafe`, bounded output size.

use std::cmp::Ordering;

#[derive(Clone)]
pub(crate) struct HuffTable {
    max_bits: usize,
    counts: [u16; 16],
    symbols: Vec<u16>,
}

impl HuffTable {
    pub(crate) fn build(lengths: &[u8]) -> Result<Self, &'static str> {
        let mut counts = [0u16; 16];
        let mut max_bits = 0usize;
        for &len in lengths {
            let l = len as usize;
            if l > 15 {
                return Err("code length exceeds 15");
            }
            if l > 0 {
                counts[l] = counts[l].checked_add(1).ok_or("too many codes")?;
                if l > max_bits {
                    max_bits = l;
                }
            }
        }
        let mut offsets = [0usize; 16];
        let mut sum = 0usize;
        for bits in 1..=15 {
            offsets[bits] = sum;
            sum += counts[bits] as usize;
        }
        let mut symbols = vec![0u16; sum];
        for (sym, &len) in lengths.iter().enumerate() {
            let l = len as usize;
            if l > 0 {
                symbols[offsets[l]] = u16::try_from(sym).map_err(|_| "symbol overflow")?;
                offsets[l] += 1;
            }
        }
        Ok(Self {
            max_bits,
            counts,
            symbols,
        })
    }

    pub(crate) fn decode(&self, br: &mut BitReader<'_>) -> Result<u16, &'static str> {
        let mut code = 0u32;
        let mut first = 0u32;
        let mut index = 0usize;
        for len in 1..=self.max_bits {
            code |= br.read_bits(1)?;
            let count = u32::from(self.counts[len]);
            if code < first + count {
                let idx = index + (code - first) as usize;
                return self.symbols.get(idx).copied().ok_or("huffman index");
            }
            index += count as usize;
            first = (first + count) << 1;
            code <<= 1;
        }
        Err("invalid huffman code")
    }
}

pub(crate) struct BitReader<'a> {
    data: &'a [u8],
    pos: usize,
    buf: u64,
    bits: u32,
}

impl<'a> BitReader<'a> {
    pub(crate) fn new(data: &'a [u8]) -> Self {
        Self {
            data,
            pos: 0,
            buf: 0,
            bits: 0,
        }
    }

    pub(crate) fn read_bits(&mut self, n: u32) -> Result<u32, &'static str> {
        while self.bits < n {
            let b = *self.data.get(self.pos).ok_or("unexpected EOF")?;
            self.pos += 1;
            self.buf |= u64::from(b) << self.bits;
            self.bits += 8;
        }
        let val = u32::try_from(self.buf & ((1u64 << n) - 1)).map_err(|_| "bits overflow")?;
        self.buf >>= n;
        self.bits -= n;
        Ok(val)
    }

    pub(crate) fn align_byte(&mut self) {
        let skip = self.bits % 8;
        self.buf >>= skip;
        self.bits -= skip;
    }

    pub(crate) fn read_exact_bytes(&mut self, n: usize) -> Result<Vec<u8>, &'static str> {
        let mut out = Vec::with_capacity(n);
        for _ in 0..n {
            out.push(u8::try_from(self.read_bits(8)?).map_err(|_| "byte overflow")?);
        }
        Ok(out)
    }
}

const LEN_BASE: [usize; 29] = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
];
const LEN_EXTRA: [u32; 29] = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE: [usize; 30] = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
    2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA: [u32; 30] = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13,
    13,
];
const CODE_LEN_ORDER: [usize; 19] = [
    16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
];

fn fixed_tables() -> Result<(HuffTable, HuffTable), &'static str> {
    let mut lit = [8u8; 288];
    for b in &mut lit[144..256] {
        *b = 9;
    }
    for b in &mut lit[256..280] {
        *b = 7;
    }
    Ok((HuffTable::build(&lit)?, HuffTable::build(&[5u8; 32])?))
}

fn read_dynamic_tables(br: &mut BitReader<'_>) -> Result<(HuffTable, HuffTable), &'static str> {
    let hlit = br.read_bits(5)? as usize + 257;
    let hdist = br.read_bits(5)? as usize + 1;
    let hclen = br.read_bits(4)? as usize + 4;
    let mut cl_lens = [0u8; 19];
    for &idx in CODE_LEN_ORDER.iter().take(hclen) {
        cl_lens[idx] = u8::try_from(br.read_bits(3)?).map_err(|_| "cl len overflow")?;
    }
    let cl_table = HuffTable::build(&cl_lens)?;
    let total = hlit + hdist;
    let mut lens = Vec::with_capacity(total);
    while lens.len() < total {
        let sym = cl_table.decode(br)?;
        if sym < 16 {
            lens.push(u8::try_from(sym).map_err(|_| "cl sym overflow")?);
        } else {
            let (val, rep) = match sym {
                16 => {
                    let prev = *lens.last().ok_or("repeat without prev")?;
                    (prev, br.read_bits(2)? as usize + 3)
                }
                17 => (0u8, br.read_bits(3)? as usize + 3),
                18 => (0u8, br.read_bits(7)? as usize + 11),
                _ => return Err("invalid cl sym"),
            };
            if lens.len() + rep > total {
                return Err("code lengths overflow");
            }
            lens.extend(std::iter::repeat_n(val, rep));
        }
    }
    Ok((
        HuffTable::build(&lens[..hlit])?,
        HuffTable::build(&lens[hlit..])?,
    ))
}

fn decode_huff_block(
    br: &mut BitReader<'_>,
    lit_t: &HuffTable,
    dist_t: &HuffTable,
    out: &mut Vec<u8>,
    max_bytes: usize,
) -> Result<(), &'static str> {
    loop {
        let sym = lit_t.decode(br)? as usize;
        match sym.cmp(&256) {
            Ordering::Less => {
                if out.len() >= max_bytes {
                    return Err("inflate output cap exceeded");
                }
                out.push(u8::try_from(sym).map_err(|_| "literal overflow")?);
            }
            Ordering::Equal => return Ok(()),
            Ordering::Greater => {
                let lidx = sym.checked_sub(257).ok_or("bad length sym")?;
                let base = *LEN_BASE.get(lidx).ok_or("bad length sym")?;
                let extra = *LEN_EXTRA.get(lidx).ok_or("bad length extra")?;
                let length = base + br.read_bits(extra)? as usize;
                let dsym = dist_t.decode(br)? as usize;
                let dbase = *DIST_BASE.get(dsym).ok_or("bad dist sym")?;
                let dextra = *DIST_EXTRA.get(dsym).ok_or("bad dist extra")?;
                let dist = dbase + br.read_bits(dextra)? as usize;
                if dist == 0 || dist > out.len() {
                    return Err("invalid back-reference");
                }
                if out.len().saturating_add(length) > max_bytes {
                    return Err("inflate output cap exceeded");
                }
                for _ in 0..length {
                    let b = out[out.len() - dist];
                    out.push(b);
                }
            }
        }
    }
}

/// Decompresses a raw RFC 1951 DEFLATE stream (with bounded output size `max_bytes`).
pub fn inflate_raw(data: &[u8], max_bytes: usize) -> Result<Vec<u8>, &'static str> {
    let mut br = BitReader::new(data);
    let mut out = Vec::new();
    loop {
        let bfinal = br.read_bits(1)?;
        let btype = br.read_bits(2)?;
        match btype {
            0 => {
                br.align_byte();
                let hdr = br.read_exact_bytes(4)?;
                let len = u16::from_le_bytes([hdr[0], hdr[1]]) as usize;
                let nlen = u16::from_le_bytes([hdr[2], hdr[3]]) as usize;
                if (len ^ 0xffff) != nlen {
                    return Err("invalid stored block len");
                }
                if out.len().saturating_add(len) > max_bytes {
                    return Err("inflate output cap exceeded");
                }
                out.extend_from_slice(&br.read_exact_bytes(len)?);
            }
            1 => {
                let (lt, dt) = fixed_tables()?;
                decode_huff_block(&mut br, &lt, &dt, &mut out, max_bytes)?;
            }
            2 => {
                let (lt, dt) = read_dynamic_tables(&mut br)?;
                decode_huff_block(&mut br, &lt, &dt, &mut out, max_bytes)?;
            }
            _ => return Err("invalid deflate block type"),
        }
        if bfinal == 1 {
            break;
        }
    }
    Ok(out)
}

/// Decompresses an RFC 1950 zlib stream (with bounded output size `max_bytes`).
pub fn zlib_inflate(data: &[u8], max_bytes: usize) -> Result<Vec<u8>, &'static str> {
    if data.len() < 2 {
        return Err("zlib stream too short");
    }
    let cmf = data[0];
    let flg = data[1];
    if (cmf & 0x0f) != 8 || (cmf >> 4) > 7 {
        return Err("unsupported zlib method/window");
    }
    if ((u16::from(cmf) << 8) | u16::from(flg)) % 31 != 0 {
        return Err("invalid zlib header checksum");
    }
    let start = if (flg & 0x20) != 0 { 6 } else { 2 };
    if start > data.len() {
        return Err("truncated zlib header");
    }
    inflate_raw(&data[start..], max_bytes)
}

fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let p = i32::from(a) + i32::from(b) - i32::from(c);
    let pa = (p - i32::from(a)).abs();
    let pb = (p - i32::from(b)).abs();
    let pc = (p - i32::from(c)).abs();
    if pa <= pb && pa <= pc {
        a
    } else if pb <= pc {
        b
    } else {
        c
    }
}

/// Applies PNG row unfiltering (`/Predictor 10..=15`) with byte width `row_bytes` and pixel `bpp`.
pub(crate) fn unfilter_png_predictor_bpp(
    raw: &[u8],
    row_bytes: usize,
    bpp: usize,
) -> Result<Vec<u8>, &'static str> {
    if row_bytes == 0 {
        return Err("invalid predictor columns");
    }
    let bpp = bpp.max(1);
    let stride = row_bytes
        .checked_add(1)
        .ok_or("predictor stride overflow")?;
    if !raw.len().is_multiple_of(stride) {
        return Err("predictor length mismatch");
    }
    let rows = raw.len() / stride;
    let mut out = vec![0u8; rows * row_bytes];
    for r in 0..rows {
        let filter = raw[r * stride];
        let src = &raw[r * stride + 1..(r + 1) * stride];
        let row_start = r * row_bytes;
        for c in 0..row_bytes {
            let x = src[c];
            let a = if c >= bpp {
                out[row_start + c - bpp]
            } else {
                0
            };
            let b = if r > 0 {
                out[row_start - row_bytes + c]
            } else {
                0
            };
            let pc = if r > 0 && c >= bpp {
                out[row_start - row_bytes + c - bpp]
            } else {
                0
            };
            out[row_start + c] = match filter {
                0 => x,
                1 => x.wrapping_add(a),
                2 => x.wrapping_add(b),
                3 => x.wrapping_add(u8::midpoint(a, b)),
                4 => x.wrapping_add(paeth(a, b, pc)),
                _ => return Err("unsupported PNG filter byte"),
            };
        }
    }
    Ok(out)
}

/// Applies PNG row unfiltering (`/Predictor 10..=15`) with byte width `columns` (bpp = 1).
pub(crate) fn unfilter_png_predictor(raw: &[u8], columns: usize) -> Result<Vec<u8>, &'static str> {
    unfilter_png_predictor_bpp(raw, columns, 1)
}
