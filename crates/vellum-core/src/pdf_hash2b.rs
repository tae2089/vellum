//! ISO 32000-2 Algorithm 2.B hardened password hash (PDF 2.0 AES-256, R=6).
//! Reuses pure-Rust AES-128 from `pdf_crypto` and `sha2` (`Sha256`/`Sha384`/`Sha512`),
//! zeroizing sensitive intermediate buffers before returning.

use sha2::{Digest, Sha256, Sha384, Sha512};

use crate::pdf_crypto::{PdfCryptoError, encrypt_block, expand_key};

fn zeroize_bytes(buf: &mut [u8]) {
    buf.fill(0);
    std::hint::black_box(&buf);
}

fn aes128_cbc_encrypt_no_pad(
    key: &[u8],
    iv: &[u8],
    plaintext: &[u8],
) -> Result<Vec<u8>, PdfCryptoError> {
    if !plaintext.len().is_multiple_of(16) || iv.len() < 16 {
        return Err(PdfCryptoError::InvalidCiphertextLength);
    }
    let (round_keys, nr) = expand_key(key)?;
    let mut prev = [0u8; 16];
    prev.copy_from_slice(&iv[..16]);
    let mut out = Vec::with_capacity(plaintext.len());
    for chunk in plaintext.as_chunks::<16>().0 {
        let mut block = [0u8; 16];
        for i in 0..16 {
            block[i] = chunk[i] ^ prev[i];
        }
        encrypt_block(&mut block, &round_keys, nr);
        out.extend_from_slice(&block);
        prev = block;
    }
    zeroize_bytes(&mut prev);
    Ok(out)
}

fn hash_mod3(e: &[u8]) -> Vec<u8> {
    let mut mod3 = 0usize;
    for &b in &e[..16] {
        mod3 = (mod3 * 256 + usize::from(b)) % 3;
    }
    match mod3 {
        0 => Sha256::digest(e).to_vec(),
        1 => Sha384::digest(e).to_vec(),
        _ => Sha512::digest(e).to_vec(),
    }
}

/// Computes the 32-byte ISO 32000-2 Algorithm 2.B hash for PDF 2.0 (V=5/R=6).
pub fn compute_hash_2b(
    password_bytes: &[u8],
    salt8: &[u8],
    u_entry48: &[u8],
) -> Result<[u8; 32], PdfCryptoError> {
    let pwd_len = password_bytes.len().min(127);
    let mut pwd = password_bytes[..pwd_len].to_vec();

    let mut init_hasher = Sha256::new();
    init_hasher.update(&pwd);
    init_hasher.update(salt8);
    init_hasher.update(u_entry48);
    let mut k = init_hasher.finalize().to_vec();

    let mut e = Vec::<u8>::new();
    let mut unit = Vec::with_capacity(pwd.len() + 64 + u_entry48.len());
    let mut k1 = Vec::new();
    let mut round = 0usize;

    while round < 64 || usize::from(e.last().copied().unwrap_or(0)) > round - 32 {
        unit.clear();
        unit.extend_from_slice(&pwd);
        unit.extend_from_slice(&k);
        unit.extend_from_slice(u_entry48);

        k1.clear();
        k1.reserve(unit.len() * 64);
        for _ in 0..64 {
            k1.extend_from_slice(&unit);
        }

        let next_e = aes128_cbc_encrypt_no_pad(&k[..16], &k[16..32], &k1)?;
        zeroize_bytes(&mut e);
        e = next_e;

        let next_k = hash_mod3(&e);
        zeroize_bytes(&mut k);
        k = next_k;
        round += 1;
    }

    let mut out = [0u8; 32];
    out.copy_from_slice(&k[..32]);
    zeroize_bytes(&mut pwd);
    zeroize_bytes(&mut k);
    zeroize_bytes(&mut unit);
    zeroize_bytes(&mut k1);
    zeroize_bytes(&mut e);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compute_hash_2b_is_deterministic_and_handles_empty_u_entry() {
        let salt = [0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08];
        let a = compute_hash_2b(b"vellum-secret", &salt, &[]).expect("hash2b");
        let b = compute_hash_2b(b"vellum-secret", &salt, &[]).expect("hash2b");
        let c = compute_hash_2b(b"other-secret", &salt, &[]).expect("hash2b");
        assert_eq!(a, b);
        assert_ne!(a, c);

        let u48 = [0xabu8; 48];
        let with_u = compute_hash_2b(b"vellum-secret", &salt, &u48).expect("hash2b with u");
        assert_ne!(a, with_u);
    }
}
