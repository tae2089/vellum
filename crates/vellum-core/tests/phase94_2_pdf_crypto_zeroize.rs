//! Phase 94-2 tests for pure-Rust PDF crypto primitives and zeroization paths (#1202).

use vellum_core::{PdfCryptoError, decrypt_aes_cbc, encrypt_aes_cbc, encrypt_rc4};

#[test]
fn rc4_roundtrips_and_rejects_invalid_keys() {
    let key = b"Key";
    let plaintext = b"Plaintext";
    let ct = encrypt_rc4(key, plaintext).expect("rc4 encrypt");
    assert_eq!(ct, [0xbb, 0xf3, 0x16, 0xe8, 0xd9, 0x40, 0xaf, 0x0a, 0xd3]);
    let pt = encrypt_rc4(key, &ct).expect("rc4 decrypt");
    assert_eq!(pt, plaintext);

    assert_eq!(
        encrypt_rc4(&[], plaintext),
        Err(PdfCryptoError::InvalidKeyLength(0))
    );
    let too_long = [0x42u8; 257];
    assert_eq!(
        encrypt_rc4(&too_long, plaintext),
        Err(PdfCryptoError::InvalidKeyLength(257))
    );
}

#[test]
fn aes_128_and_256_cbc_roundtrip_multiple_sizes() {
    let k128 = [
        0x00u8, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e,
        0x0f,
    ];
    let k256 = [
        0x00u8, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e,
        0x0f, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d,
        0x1e, 0x1f,
    ];
    let iv = [0x42u8; 16];

    for key in [&k128[..], &k256[..]] {
        for payload in [
            &b""[..],
            &b"hello"[..],
            &b"exact-16-bytes!!"[..],
            &b"multi-block synthetic PDF body text BT (Phase 94-2) Tj ET"[..],
        ] {
            let ct = encrypt_aes_cbc(key, &iv, payload).expect("aes encrypt");
            assert_eq!(&ct[..16], &iv);
            assert_eq!(ct.len() % 16, 0);
            let pt = decrypt_aes_cbc(key, &ct).expect("aes decrypt");
            assert_eq!(pt, payload);
        }
    }
}

#[test]
fn aes_cbc_rejects_bad_key_length_ciphertext_and_padding() {
    let iv = [0x11u8; 16];
    let bad_key = [0xaa; 15];
    assert_eq!(
        encrypt_aes_cbc(&bad_key, &iv, b"abc"),
        Err(PdfCryptoError::InvalidKeyLength(15))
    );

    let key = [0x22u8; 16];
    assert_eq!(
        decrypt_aes_cbc(&key, &[0u8; 16]),
        Err(PdfCryptoError::InvalidCiphertextLength)
    );
    assert_eq!(
        decrypt_aes_cbc(&key, &[0u8; 33]),
        Err(PdfCryptoError::InvalidCiphertextLength)
    );

    let mut ct = encrypt_aes_cbc(&key, &iv, b"secret-body").expect("encrypt");
    if let Some(last) = ct.last_mut() {
        *last ^= 0xff;
    }
    assert_eq!(
        decrypt_aes_cbc(&key, &ct),
        Err(PdfCryptoError::InvalidPadding)
    );
}
