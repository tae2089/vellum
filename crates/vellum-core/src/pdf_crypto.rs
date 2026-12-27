//! Pure-Rust PDF encryption primitives: RC4-128 and FIPS-197 AES-128/256-CBC.

use thiserror::Error;

pub const MAX_CRYPTO_INPUT_BYTES: usize = 128 * 1024 * 1024;

/// Volatile zeroize helper preventing dead-store elimination without adding new crate deps.
#[inline(never)]
pub(crate) fn zeroize_bytes(buf: &mut [u8]) {
    for byte in buf.iter_mut() {
        // SAFETY: `byte` is a valid, aligned, uniquely borrowed mutable reference.
        unsafe { std::ptr::write_volatile(byte, 0) };
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}

#[inline(never)]
pub(crate) fn zeroize_round_keys(round_keys: &mut [[u8; 16]]) {
    for rk in round_keys.iter_mut() {
        zeroize_bytes(rk);
    }
}

struct ZeroizingBytes(Vec<u8>);

impl Drop for ZeroizingBytes {
    fn drop(&mut self) {
        zeroize_bytes(&mut self.0);
    }
}

struct ZeroizingRoundKeys(Vec<[u8; 16]>);

impl Drop for ZeroizingRoundKeys {
    fn drop(&mut self) {
        zeroize_round_keys(&mut self.0);
    }
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum PdfCryptoError {
    #[error("invalid key length ({0} bytes); expected 16 or 32")]
    InvalidKeyLength(usize),
    #[error("input exceeds maximum crypto buffer size ({0} bytes)")]
    InputTooLarge(usize),
    #[error("ciphertext length is not a multiple of 16 bytes")]
    InvalidCiphertextLength,
    #[error("invalid PKCS#7 padding")]
    InvalidPadding,
}

/// Applies RC4 stream cipher (symmetric encrypt/decrypt) using `key` to `data`.
pub fn encrypt_rc4(key: &[u8], data: &[u8]) -> Result<Vec<u8>, PdfCryptoError> {
    if key.is_empty() || key.len() > 256 {
        return Err(PdfCryptoError::InvalidKeyLength(key.len()));
    }
    if data.len() > MAX_CRYPTO_INPUT_BYTES {
        return Err(PdfCryptoError::InputTooLarge(MAX_CRYPTO_INPUT_BYTES));
    }
    let mut s = [0u8; 256];
    for (i, slot) in s.iter_mut().enumerate() {
        *slot = u8::try_from(i).unwrap_or(0);
    }
    let mut j: usize = 0;
    for i in 0..256 {
        j = (j + usize::from(s[i]) + usize::from(key[i % key.len()])) & 0xFF;
        s.swap(i, j);
    }
    let mut i: usize = 0;
    j = 0;
    let mut out = Vec::with_capacity(data.len());
    for &byte in data {
        i = (i + 1) & 0xFF;
        j = (j + usize::from(s[i])) & 0xFF;
        s.swap(i, j);
        let k = s[(usize::from(s[i]) + usize::from(s[j])) & 0xFF];
        out.push(byte ^ k);
    }
    zeroize_bytes(&mut s);
    Ok(out)
}

const SBOX: [u8; 256] = [
    0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
    0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
    0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
    0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
    0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
    0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
    0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
    0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
    0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
    0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
    0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
    0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
    0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
    0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
    0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
    0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
];

const INV_SBOX: [u8; 256] = {
    let mut inv = [0u8; 256];
    let mut i = 0u8;
    loop {
        inv[SBOX[i as usize] as usize] = i;
        if i == 255 {
            break;
        }
        i += 1;
    }
    inv
};

const RCON: [u8; 11] = [
    0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36,
];

fn xtime(x: u8) -> u8 {
    (x << 1) ^ (((x >> 7) & 1) * 0x1b)
}

fn gf_mul(mut a: u8, mut b: u8) -> u8 {
    let mut res = 0u8;
    for _ in 0..8 {
        if (b & 1) != 0 {
            res ^= a;
        }
        a = xtime(a);
        b >>= 1;
    }
    res
}

pub(crate) fn expand_key(key: &[u8]) -> Result<(Vec<[u8; 16]>, usize), PdfCryptoError> {
    let (nk, nr) = match key.len() {
        16 => (4usize, 10usize),
        32 => (8usize, 14usize),
        n => return Err(PdfCryptoError::InvalidKeyLength(n)),
    };
    let total_words = 4 * (nr + 1);
    let mut w = vec![[0u8; 4]; total_words];
    for (i, slot) in w.iter_mut().take(nk).enumerate() {
        slot.copy_from_slice(&key[i * 4..i * 4 + 4]);
    }
    for i in nk..total_words {
        let mut temp = w[i - 1];
        if i % nk == 0 {
            temp = [
                SBOX[usize::from(temp[1])] ^ RCON[i / nk],
                SBOX[usize::from(temp[2])],
                SBOX[usize::from(temp[3])],
                SBOX[usize::from(temp[0])],
            ];
        } else if nk > 6 && i % nk == 4 {
            for b in &mut temp {
                *b = SBOX[usize::from(*b)];
            }
        }
        for b in 0..4 {
            w[i][b] = w[i - nk][b] ^ temp[b];
        }
    }
    let mut round_keys = Vec::with_capacity(nr + 1);
    for r in 0..=nr {
        let mut rk = [0u8; 16];
        for c in 0..4 {
            rk[c * 4..c * 4 + 4].copy_from_slice(&w[r * 4 + c]);
        }
        round_keys.push(rk);
    }
    for word in &mut w {
        zeroize_bytes(word);
    }
    Ok((round_keys, nr))
}

fn add_round_key(state: &mut [u8; 16], rk: &[u8; 16]) {
    for (s, k) in state.iter_mut().zip(rk.iter()) {
        *s ^= *k;
    }
}

fn shift_rows(s: &mut [u8; 16]) {
    s.swap(1, 5);
    s.swap(5, 9);
    s.swap(9, 13);
    s.swap(2, 10);
    s.swap(6, 14);
    s.swap(15, 11);
    s.swap(11, 7);
    s.swap(7, 3);
}

fn inv_shift_rows(s: &mut [u8; 16]) {
    s.swap(13, 9);
    s.swap(9, 5);
    s.swap(5, 1);
    s.swap(2, 10);
    s.swap(6, 14);
    s.swap(3, 7);
    s.swap(7, 11);
    s.swap(11, 15);
}

fn mix_columns(s: &mut [u8; 16]) {
    for c in 0..4 {
        let i = c * 4;
        let (a0, a1, a2, a3) = (s[i], s[i + 1], s[i + 2], s[i + 3]);
        s[i] = gf_mul(a0, 2) ^ gf_mul(a1, 3) ^ a2 ^ a3;
        s[i + 1] = a0 ^ gf_mul(a1, 2) ^ gf_mul(a2, 3) ^ a3;
        s[i + 2] = a0 ^ a1 ^ gf_mul(a2, 2) ^ gf_mul(a3, 3);
        s[i + 3] = gf_mul(a0, 3) ^ a1 ^ a2 ^ gf_mul(a3, 2);
    }
}

fn inv_mix_columns(s: &mut [u8; 16]) {
    for c in 0..4 {
        let i = c * 4;
        let (a0, a1, a2, a3) = (s[i], s[i + 1], s[i + 2], s[i + 3]);
        s[i] = gf_mul(a0, 14) ^ gf_mul(a1, 11) ^ gf_mul(a2, 13) ^ gf_mul(a3, 9);
        s[i + 1] = gf_mul(a0, 9) ^ gf_mul(a1, 14) ^ gf_mul(a2, 11) ^ gf_mul(a3, 13);
        s[i + 2] = gf_mul(a0, 13) ^ gf_mul(a1, 9) ^ gf_mul(a2, 14) ^ gf_mul(a3, 11);
        s[i + 3] = gf_mul(a0, 11) ^ gf_mul(a1, 13) ^ gf_mul(a2, 9) ^ gf_mul(a3, 14);
    }
}

pub(crate) fn encrypt_block(block: &mut [u8; 16], round_keys: &[[u8; 16]], nr: usize) {
    add_round_key(block, &round_keys[0]);
    for rk in &round_keys[1..nr] {
        for b in block.iter_mut() {
            *b = SBOX[usize::from(*b)];
        }
        shift_rows(block);
        mix_columns(block);
        add_round_key(block, rk);
    }
    for b in block.iter_mut() {
        *b = SBOX[usize::from(*b)];
    }
    shift_rows(block);
    add_round_key(block, &round_keys[nr]);
}

fn decrypt_block(block: &mut [u8; 16], round_keys: &[[u8; 16]], nr: usize) {
    add_round_key(block, &round_keys[nr]);
    for r in (1..nr).rev() {
        inv_shift_rows(block);
        for b in block.iter_mut() {
            *b = INV_SBOX[usize::from(*b)];
        }
        add_round_key(block, &round_keys[r]);
        inv_mix_columns(block);
    }
    inv_shift_rows(block);
    for b in block.iter_mut() {
        *b = INV_SBOX[usize::from(*b)];
    }
    add_round_key(block, &round_keys[0]);
}

/// Encrypts `data` using AES-128-CBC or AES-256-CBC with PKCS#7 padding (prepends `iv`).
pub fn encrypt_aes_cbc(key: &[u8], iv: &[u8; 16], data: &[u8]) -> Result<Vec<u8>, PdfCryptoError> {
    if data.len() > MAX_CRYPTO_INPUT_BYTES {
        return Err(PdfCryptoError::InputTooLarge(MAX_CRYPTO_INPUT_BYTES));
    }
    let (round_keys, nr) = expand_key(key)?;
    let round_keys = ZeroizingRoundKeys(round_keys);
    let pad_len = 16 - (data.len() % 16);
    let mut padded = Vec::with_capacity(data.len() + pad_len);
    padded.extend_from_slice(data);
    padded.resize(data.len() + pad_len, u8::try_from(pad_len).unwrap_or(16));
    let padded = ZeroizingBytes(padded);

    let mut out = Vec::with_capacity(16 + padded.0.len());
    out.extend_from_slice(iv);
    let mut prev = *iv;
    let mut block = [0u8; 16];
    for chunk in padded.0.as_chunks::<16>().0 {
        for i in 0..16 {
            block[i] = chunk[i] ^ prev[i];
        }
        encrypt_block(&mut block, &round_keys.0, nr);
        out.extend_from_slice(&block);
        prev = block;
    }
    zeroize_bytes(&mut prev);
    zeroize_bytes(&mut block);
    Ok(out)
}

/// Decrypts an IV-prefixed AES-128-CBC or AES-256-CBC ciphertext with PKCS#7 unpadding.
pub fn decrypt_aes_cbc(key: &[u8], iv_and_ct: &[u8]) -> Result<Vec<u8>, PdfCryptoError> {
    if iv_and_ct.len() < 32 || !iv_and_ct.len().is_multiple_of(16) {
        return Err(PdfCryptoError::InvalidCiphertextLength);
    }
    let (round_keys, nr) = expand_key(key)?;
    let round_keys = ZeroizingRoundKeys(round_keys);
    let mut prev = [0u8; 16];
    prev.copy_from_slice(&iv_and_ct[..16]);
    let mut block = [0u8; 16];
    let mut out = ZeroizingBytes(Vec::with_capacity(iv_and_ct.len() - 16));
    for &chunk in iv_and_ct[16..].as_chunks::<16>().0 {
        block = chunk;
        decrypt_block(&mut block, &round_keys.0, nr);
        for i in 0..16 {
            out.0.push(block[i] ^ prev[i]);
        }
        prev = chunk;
    }
    zeroize_bytes(&mut prev);
    zeroize_bytes(&mut block);
    let pad = usize::from(*out.0.last().ok_or(PdfCryptoError::InvalidPadding)?);
    if pad == 0 || pad > 16 || pad > out.0.len() {
        return Err(PdfCryptoError::InvalidPadding);
    }
    let pad_start = out.0.len() - pad;
    if out.0[pad_start..].iter().any(|&b| usize::from(b) != pad) {
        return Err(PdfCryptoError::InvalidPadding);
    }
    zeroize_bytes(&mut out.0[pad_start..]);
    out.0.truncate(pad_start);
    Ok(std::mem::take(&mut out.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zeroize_helpers_clear_bytes_and_round_keys() {
        let mut buf = [0xaau8; 32];
        zeroize_bytes(&mut buf);
        assert!(buf.iter().all(|&b| b == 0));

        let mut rks = vec![[0x55u8; 16], [0xbbu8; 16]];
        zeroize_round_keys(&mut rks);
        assert!(rks.iter().flatten().all(|&b| b == 0));
    }
}
