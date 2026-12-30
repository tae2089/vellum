//! Pure-Rust TIFF 6.0 MSB-first LZW decoder (9-12 bit variable codes, early change).
//! Zero external dependencies, zero `unsafe`, bounded output size.

const CLEAR_CODE: u16 = 256;
const EOI_CODE: u16 = 257;
const FIRST_CODE: u16 = 258;
const MAX_DICT_SIZE: usize = 4096;

struct LzwReader<'a> {
    src: &'a [u8],
    bit_pos: usize,
    total_bits: usize,
}

impl LzwReader<'_> {
    fn read_bits_msb(&mut self, bit_width: usize) -> u16 {
        if self.bit_pos + bit_width > self.total_bits {
            return EOI_CODE;
        }
        let mut value = 0u32;
        let mut bits_left = bit_width;
        while bits_left > 0 {
            let byte_idx = self.bit_pos >> 3;
            let bit_in_byte = self.bit_pos & 7;
            let avail = bits_left.min(8 - bit_in_byte);
            let shift = 8 - bit_in_byte - avail;
            let mask = (1u32 << avail) - 1;
            let b = u32::from(self.src.get(byte_idx).copied().unwrap_or(0));
            value = (value << avail) | ((b >> shift) & mask);
            self.bit_pos += avail;
            bits_left -= avail;
        }
        u16::try_from(value).unwrap_or(EOI_CODE)
    }
}

fn write_string(
    out: &mut Vec<u8>,
    max_len: usize,
    prefix: &[i16; MAX_DICT_SIZE],
    suffix: &[u8; MAX_DICT_SIZE],
    code: usize,
    stack: &mut [u8; MAX_DICT_SIZE],
) -> u8 {
    let mut sp = 0usize;
    let mut cur = i32::try_from(code).unwrap_or(-1);
    while cur >= 0 && sp < MAX_DICT_SIZE {
        let Ok(idx) = usize::try_from(cur) else {
            break;
        };
        stack[sp] = suffix[idx];
        sp += 1;
        cur = i32::from(prefix[idx]);
    }
    let first_byte = if sp > 0 { stack[sp - 1] } else { 0 };
    while sp > 0 && out.len() < max_len {
        sp -= 1;
        out.push(stack[sp]);
    }
    first_byte
}

const fn bump_bit_width(next_code: usize, bit_width: usize, early_change: bool) -> usize {
    let offset = if early_change { 1 } else { 0 };
    match next_code + offset {
        512 => 10,
        1024 => 11,
        2048 => 12,
        _ => bit_width,
    }
}

/// Decodes a TIFF 6.0 / PDF MSB-first LZW byte stream into at most `max_len` bytes.
pub fn decode_pdf_lzw(
    src: &[u8],
    max_len: usize,
    early_change: bool,
) -> Result<Vec<u8>, &'static str> {
    let mut out = Vec::with_capacity(max_len.min(src.len().saturating_mul(4)));
    let mut prefix = [-1i16; MAX_DICT_SIZE];
    let mut suffix = [0u8; MAX_DICT_SIZE];
    let mut stack = [0u8; MAX_DICT_SIZE];
    for (i, slot) in suffix.iter_mut().take(256).enumerate() {
        *slot = u8::try_from(i).unwrap_or(0);
    }

    let mut reader = LzwReader {
        src,
        bit_pos: 0,
        total_bits: src.len().saturating_mul(8),
    };
    let mut bit_width = 9usize;
    let mut next_code = usize::from(FIRST_CODE);
    let mut old_code: Option<usize> = None;

    while out.len() < max_len {
        let code = reader.read_bits_msb(bit_width);
        if code == EOI_CODE {
            break;
        }
        if code == CLEAR_CODE {
            bit_width = 9;
            next_code = usize::from(FIRST_CODE);
            old_code = None;
            continue;
        }
        let code_usize = usize::from(code);
        let Some(prev) = old_code else {
            if code >= 256 {
                return Err("corrupt TIFF LZW stream (invalid first code)");
            }
            out.push(u8::try_from(code).unwrap_or(0));
            old_code = Some(code_usize);
            continue;
        };
        let first_byte = match code_usize.cmp(&next_code) {
            std::cmp::Ordering::Less => {
                write_string(&mut out, max_len, &prefix, &suffix, code_usize, &mut stack)
            }
            std::cmp::Ordering::Equal => {
                let fb = write_string(&mut out, max_len, &prefix, &suffix, prev, &mut stack);
                if out.len() < max_len {
                    out.push(fb);
                }
                fb
            }
            std::cmp::Ordering::Greater => return Err("corrupt TIFF LZW code"),
        };
        if next_code < MAX_DICT_SIZE {
            prefix[next_code] = i16::try_from(prev).unwrap_or(-1);
            suffix[next_code] = first_byte;
            next_code += 1;
            bit_width = bump_bit_width(next_code, bit_width, early_change);
        }
        old_code = Some(code_usize);
    }
    Ok(out)
}

/// Decodes a TIFF 6.0 MSB-first LZW byte stream (`EarlyChange = 1`) into at most `max_len` bytes.
pub fn decode_tiff_lzw(src: &[u8], max_len: usize) -> Result<Vec<u8>, &'static str> {
    decode_pdf_lzw(src, max_len, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_minimal_lzw_stream_with_clear_and_eoi() {
        // CLEAR (256), 'A' (65), 'B' (66), 258 ("AB"), EOI (257) at 9-bit MSB-first.
        let codes: [u16; 5] = [256, 65, 66, 258, 257];
        let mut bits = Vec::new();
        for c in codes {
            for i in (0..9).rev() {
                bits.push((c >> i) & 1);
            }
        }
        let mut bytes = vec![0u8; bits.len().div_ceil(8)];
        for (idx, b) in bits.into_iter().enumerate() {
            if b == 1 {
                bytes[idx >> 3] |= 1 << (7 - (idx & 7));
            }
        }
        let decoded = decode_tiff_lzw(&bytes, 16).expect("lzw");
        assert_eq!(decoded, b"ABAB");
    }
}
