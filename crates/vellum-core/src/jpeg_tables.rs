//! Standard ISO/IEC 10918-1 Annex K quantization, zigzag, and Huffman tables for baseline JPEG.

pub(crate) const ZIGZAG: [usize; 64] = [
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
    13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59,
    52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

pub(crate) const STD_LUMA_Q: [u16; 64] = [
    16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56,
    14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113,
    92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];

pub(crate) const STD_CHROMA_Q: [u16; 64] = [
    17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99,
    47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
    99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
];

pub(crate) const DC_LUMA_BITS: [u8; 16] = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
pub(crate) const DC_LUMA_VALS: [u8; 12] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

pub(crate) const DC_CHROMA_BITS: [u8; 16] = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
pub(crate) const DC_CHROMA_VALS: [u8; 12] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

pub(crate) const AC_LUMA_BITS: [u8; 16] = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
pub(crate) const AC_LUMA_VALS: [u8; 162] = [
    0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
    0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
    0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
    0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
    0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
    0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
    0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
    0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
    0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
    0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
    0xf9, 0xfa,
];

pub(crate) const AC_CHROMA_BITS: [u8; 16] = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
pub(crate) const AC_CHROMA_VALS: [u8; 162] = [
    0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
    0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
    0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
    0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
    0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
    0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
    0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
    0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
    0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
    0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
    0xf9, 0xfa,
];

pub(crate) struct HuffTable {
    codes: [(u16, u8); 256],
}

impl HuffTable {
    pub(crate) fn build(bits: &[u8; 16], vals: &[u8]) -> Self {
        let mut codes = [(0u16, 0u8); 256];
        let mut code = 0u16;
        let mut idx = 0usize;
        for (len_idx, &count) in bits.iter().enumerate() {
            let bit_len = u8::try_from(len_idx + 1).unwrap_or(16);
            for _ in 0..count {
                if let Some(&sym) = vals.get(idx) {
                    codes[usize::from(sym)] = (code, bit_len);
                }
                code += 1;
                idx += 1;
            }
            code <<= 1;
        }
        Self { codes }
    }

    pub(crate) fn get(&self, sym: u8) -> (u16, u8) {
        self.codes[usize::from(sym)]
    }
}

pub(crate) fn scale_quant_table(base: &[u16; 64], quality: u8) -> [u8; 64] {
    let q = u32::from(quality.clamp(1, 100));
    let scale = if q < 50 { 5000 / q } else { 200 - q * 2 };
    let mut out = [1u8; 64];
    for (i, &v) in base.iter().enumerate() {
        let scaled = ((u32::from(v) * scale) + 50) / 100;
        out[i] = u8::try_from(scaled.clamp(1, 255)).unwrap_or(1);
    }
    out
}

pub(crate) fn build_dct_cos_table() -> [[f32; 8]; 8] {
    let mut table = [[0.0f32; 8]; 8];
    let inv_sqrt2 = std::f32::consts::FRAC_1_SQRT_2;
    let scale = std::f32::consts::PI / 16.0;
    for (u, row) in table.iter_mut().enumerate() {
        let alpha = if u == 0 { inv_sqrt2 } else { 1.0 } * 0.5;
        let uf = f32::from(u8::try_from(u).unwrap_or(0));
        for (x, cell) in row.iter_mut().enumerate() {
            let xf = f32::from(u8::try_from(x).unwrap_or(0));
            *cell = alpha * ((2.0 * xf + 1.0) * uf * scale).cos();
        }
    }
    table
}

pub(crate) struct BitWriter {
    pub(crate) out: Vec<u8>,
    buf: u32,
    bits: u8,
}

impl BitWriter {
    pub(crate) fn new(capacity: usize) -> Self {
        Self {
            out: Vec::with_capacity(capacity),
            buf: 0,
            bits: 0,
        }
    }

    fn emit_byte(&mut self, byte: u8) {
        self.out.push(byte);
        if byte == 0xff {
            self.out.push(0x00);
        }
    }

    pub(crate) fn write_bits(&mut self, code: u16, len: u8) {
        if len == 0 {
            return;
        }
        self.buf = (self.buf << len) | u32::from(code);
        self.bits += len;
        while self.bits >= 8 {
            self.bits -= 8;
            let byte = u8::try_from((self.buf >> self.bits) & 0xff).unwrap_or(0);
            self.emit_byte(byte);
        }
    }

    pub(crate) fn flush(&mut self) {
        if self.bits > 0 {
            let pad = 8 - self.bits;
            let byte = u8::try_from(((self.buf << pad) | ((1u32 << pad) - 1)) & 0xff).unwrap_or(0);
            self.emit_byte(byte);
            self.bits = 0;
            self.buf = 0;
        }
    }
}

fn write_dqt(out: &mut Vec<u8>, id: u8, table: &[u8; 64]) {
    out.extend_from_slice(&[0xff, 0xdb, 0x00, 0x43, id]);
    for &zi in &ZIGZAG {
        out.push(table[zi]);
    }
}

fn write_dht(out: &mut Vec<u8>, class_id: u8, bits: &[u8; 16], vals: &[u8]) {
    let len = u16::try_from(2 + 1 + 16 + vals.len()).unwrap_or(0);
    out.extend_from_slice(&[0xff, 0xc4]);
    out.extend_from_slice(&len.to_be_bytes());
    out.push(class_id);
    out.extend_from_slice(bits);
    out.extend_from_slice(vals);
}

pub(crate) fn write_headers(
    out: &mut Vec<u8>,
    width: u16,
    height: u16,
    grayscale: bool,
    luma_sampling: u8,
    q_luma: &[u8; 64],
    q_chroma: &[u8; 64],
) {
    out.extend_from_slice(&[
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0x00, 0x01, 0x01, 0x00, 0x00,
        0x01, 0x00, 0x01, 0x00, 0x00,
    ]);
    write_dqt(out, 0, q_luma);
    if !grayscale {
        write_dqt(out, 1, q_chroma);
    }
    let nf: u8 = if grayscale { 1 } else { 3 };
    let sof_len = u16::from(8 + nf * 3);
    out.extend_from_slice(&[0xff, 0xc0]);
    out.extend_from_slice(&sof_len.to_be_bytes());
    out.push(8);
    out.extend_from_slice(&height.to_be_bytes());
    out.extend_from_slice(&width.to_be_bytes());
    out.push(nf);
    if grayscale {
        out.extend_from_slice(&[1, 0x11, 0]);
    } else {
        out.extend_from_slice(&[1, luma_sampling, 0, 2, 0x11, 1, 3, 0x11, 1]);
    }
    write_dht(out, 0x00, &DC_LUMA_BITS, &DC_LUMA_VALS);
    write_dht(out, 0x10, &AC_LUMA_BITS, &AC_LUMA_VALS);
    if !grayscale {
        write_dht(out, 0x01, &DC_CHROMA_BITS, &DC_CHROMA_VALS);
        write_dht(out, 0x11, &AC_CHROMA_BITS, &AC_CHROMA_VALS);
    }
    let scan_len = u16::from(6 + nf * 2);
    out.extend_from_slice(&[0xff, 0xda]);
    out.extend_from_slice(&scan_len.to_be_bytes());
    out.push(nf);
    if grayscale {
        out.extend_from_slice(&[1, 0x00]);
    } else {
        out.extend_from_slice(&[1, 0x00, 2, 0x11, 3, 0x11]);
    }
    out.extend_from_slice(&[0x00, 0x3f, 0x00]);
}
