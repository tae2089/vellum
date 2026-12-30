use crate::x509::{bytes_to_hex, read_tlv};

pub(crate) const OID_SHA256: &[u8] = &[0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01];
pub(crate) const OID_SHA384: &[u8] = &[0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x02];
pub(crate) const OID_SHA512: &[u8] = &[0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x03];
const OID_MESSAGE_DIGEST: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x09, 0x04];
const OID_SUBJECT_KEY_ID: &[u8] = &[0x55, 0x1D, 0x0E];

pub(crate) const OID_RSA_ENC: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x01];
pub(crate) const OID_MGF1: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x08];
pub(crate) const OID_RSASSA_PSS: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x0A];
pub(crate) const OID_RSA_SHA256: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x0B];
pub(crate) const OID_RSA_SHA384: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x0C];
pub(crate) const OID_RSA_SHA512: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x0D];

pub(crate) const OID_EC_PUBLIC_KEY: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01];
const OID_SECP256R1: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07];
const OID_SECP384R1: &[u8] = &[0x2B, 0x81, 0x04, 0x00, 0x22];

pub(crate) const OID_ECDSA_SHA256: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x02];
pub(crate) const OID_ECDSA_SHA384: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x03];
pub(crate) const OID_ECDSA_SHA512: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x04];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DigestAlg {
    Sha256,
    Sha384,
    Sha512,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum EcCurve {
    P256,
    P384,
}

#[derive(Debug)]
pub(crate) enum PublicKeyMaterial<'a> {
    Rsa { n: &'a [u8], e: &'a [u8] },
    Ec { curve: EcCurve, point: &'a [u8] },
}

pub(crate) struct ParsedCertKey<'a> {
    pub(crate) serial_hex: String,
    pub(crate) subject_key_id: Option<&'a [u8]>,
    pub(crate) key: PublicKeyMaterial<'a>,
}

pub(crate) struct ParsedSignerInfo<'a> {
    pub(crate) serial_hex: Option<String>,
    pub(crate) subject_key_id: Option<&'a [u8]>,
    pub(crate) digest_alg: DigestAlg,
    pub(crate) signed_attrs_raw: Option<&'a [u8]>,
    pub(crate) message_digest: Option<&'a [u8]>,
    pub(crate) sig_alg_oid: &'a [u8],
    pub(crate) sig_alg_params: &'a [u8],
    pub(crate) signature: &'a [u8],
}

pub(crate) fn parse_digest_alg(alg_id_der: &[u8]) -> Option<DigestAlg> {
    let oid = read_tlv(alg_id_der)?;
    if oid.tag != 0x06 {
        return None;
    }
    match oid.value {
        OID_SHA256 => Some(DigestAlg::Sha256),
        OID_SHA384 => Some(DigestAlg::Sha384),
        OID_SHA512 => Some(DigestAlg::Sha512),
        _ => None,
    }
}

pub(crate) fn parse_spki(spki_der: &[u8]) -> Option<PublicKeyMaterial<'_>> {
    let alg = read_tlv(spki_der)?;
    if alg.tag != 0x30 {
        return None;
    }
    let alg_oid = read_tlv(alg.value)?;
    if alg_oid.tag != 0x06 {
        return None;
    }
    let bit_string = read_tlv(alg.rest)?;
    if bit_string.tag != 0x03 || bit_string.value.len() < 2 || bit_string.value[0] != 0x00 {
        return None;
    }
    let key_bytes = &bit_string.value[1..];
    if alg_oid.value == OID_RSA_ENC {
        let rsa_seq = read_tlv(key_bytes)?;
        if rsa_seq.tag != 0x30 {
            return None;
        }
        let n = read_tlv(rsa_seq.value)?;
        let e = read_tlv(n.rest)?;
        if n.tag != 0x02 || e.tag != 0x02 {
            return None;
        }
        Some(PublicKeyMaterial::Rsa {
            n: n.value,
            e: e.value,
        })
    } else if alg_oid.value == OID_EC_PUBLIC_KEY {
        let curve_oid = read_tlv(alg_oid.rest)?;
        if curve_oid.tag != 0x06 {
            return None;
        }
        let curve = match curve_oid.value {
            OID_SECP256R1 => EcCurve::P256,
            OID_SECP384R1 => EcCurve::P384,
            _ => return None,
        };
        Some(PublicKeyMaterial::Ec {
            curve,
            point: key_bytes,
        })
    } else {
        None
    }
}

pub(crate) const DEFAULT_MIN_RSA_KEY_BITS: u32 = 2048;
pub(crate) const DEFAULT_MIN_EC_KEY_BITS: u32 = 256;

fn modulus_bit_len(be_bytes: &[u8]) -> u32 {
    let stripped = be_bytes
        .iter()
        .position(|&b| b != 0)
        .map_or(&[][..], |idx| &be_bytes[idx..]);
    let Some(&first) = stripped.first() else {
        return 0;
    };
    let leading_bits = 8 - first.leading_zeros();
    let rest_bits = u32::try_from(stripped.len().saturating_sub(1))
        .unwrap_or(0)
        .saturating_mul(8);
    leading_bits.saturating_add(rest_bits)
}

/// Extracts `(key_algorithm, key_bits, weak_key)` from trailing X.509 TBS SPKI bytes (#902).
pub(crate) fn extract_spki_key_info(subject_rest: &[u8]) -> (Option<String>, Option<u32>, bool) {
    let Some(spki) = read_tlv(subject_rest) else {
        return (None, None, false);
    };
    if spki.tag != 0x30 {
        return (None, None, false);
    }
    let Some(mat) = parse_spki(spki.value) else {
        return (None, None, false);
    };
    match mat {
        PublicKeyMaterial::Rsa { n, .. } => {
            let bits = modulus_bit_len(n);
            (
                Some("RSA".to_string()),
                Some(bits),
                bits < DEFAULT_MIN_RSA_KEY_BITS,
            )
        }
        PublicKeyMaterial::Ec { curve, .. } => {
            let bits = match curve {
                EcCurve::P256 => 256,
                EcCurve::P384 => 384,
            };
            (
                Some("EC".to_string()),
                Some(bits),
                bits < DEFAULT_MIN_EC_KEY_BITS,
            )
        }
    }
}

fn parse_subject_key_id(tbs_rest: &[u8]) -> Option<&[u8]> {
    let mut cur = tbs_rest;
    while let Some(item) = read_tlv(cur) {
        cur = item.rest;
        if item.tag != 0xA3 {
            continue;
        }
        let exts = read_tlv(item.value).filter(|t| t.tag == 0x30)?;
        let mut ext_cur = exts.value;
        while let Some(ext) = read_tlv(ext_cur) {
            ext_cur = ext.rest;
            if ext.tag != 0x30 {
                continue;
            }
            let Some(oid) = read_tlv(ext.value).filter(|t| t.tag == 0x06) else {
                continue;
            };
            if oid.value != OID_SUBJECT_KEY_ID {
                continue;
            }
            let mut next = read_tlv(oid.rest);
            if let Some(ref c) = next
                && c.tag == 0x01
            {
                next = read_tlv(c.rest);
            }
            let ext_val = next.filter(|t| t.tag == 0x04)?;
            let ski = read_tlv(ext_val.value).filter(|t| t.tag == 0x04)?;
            return Some(ski.value);
        }
    }
    None
}

fn parse_cert_key(cert_inner: &[u8]) -> Option<ParsedCertKey<'_>> {
    let tbs = read_tlv(cert_inner)?;
    if tbs.tag != 0x30 {
        return None;
    }
    let first = read_tlv(tbs.value)?;
    let serial = if first.tag == 0xA0 {
        read_tlv(first.rest)?
    } else {
        first
    };
    if serial.tag != 0x02 {
        return None;
    }
    let sig_alg = read_tlv(serial.rest)?;
    let issuer = read_tlv(sig_alg.rest)?;
    let validity = read_tlv(issuer.rest)?;
    let subject = read_tlv(validity.rest)?;
    let spki = read_tlv(subject.rest)?;
    if spki.tag != 0x30 {
        return None;
    }
    Some(ParsedCertKey {
        serial_hex: bytes_to_hex(serial.value),
        subject_key_id: parse_subject_key_id(spki.rest),
        key: parse_spki(spki.value)?,
    })
}

fn parse_message_digest_attr(signed_attrs_value: &[u8]) -> Option<&[u8]> {
    let mut cur = signed_attrs_value;
    while let Some(attr) = read_tlv(cur) {
        cur = attr.rest;
        if attr.tag != 0x30 {
            continue;
        }
        let Some(oid) = read_tlv(attr.value) else {
            continue;
        };
        if oid.tag != 0x06 || oid.value != OID_MESSAGE_DIGEST {
            continue;
        }
        let set = read_tlv(oid.rest)?;
        if set.tag != 0x31 {
            return None;
        }
        let octet = read_tlv(set.value)?;
        if octet.tag == 0x04 {
            return Some(octet.value);
        }
        return None;
    }
    None
}

fn parse_signer_info(si_value: &[u8]) -> Option<ParsedSignerInfo<'_>> {
    let version = read_tlv(si_value)?;
    if version.tag != 0x02 {
        return None;
    }
    let sid = read_tlv(version.rest)?;
    let (serial_hex, subject_key_id) = match sid.tag {
        0x30 => {
            let issuer = read_tlv(sid.value)?;
            let serial = read_tlv(issuer.rest)?;
            let s = (serial.tag == 0x02).then(|| bytes_to_hex(serial.value));
            (s, None)
        }
        // RFC 5652 §5.3: CMS v3 SignerIdentifier [0] IMPLICIT SubjectKeyIdentifier.
        0x80 => (None, Some(sid.value)),
        _ => (None, None),
    };

    let digest_alg_tlv = read_tlv(sid.rest)?;
    if digest_alg_tlv.tag != 0x30 {
        return None;
    }
    let digest_alg = parse_digest_alg(digest_alg_tlv.value)?;

    let after_digest = digest_alg_tlv.rest;
    let next = read_tlv(after_digest)?;
    let (signed_attrs_raw, message_digest, sig_alg_tlv) = if next.tag == 0xA0 {
        let raw_len = after_digest.len() - next.rest.len();
        let raw = &after_digest[..raw_len];
        let md = parse_message_digest_attr(next.value);
        let sa = read_tlv(next.rest)?;
        (Some(raw), md, sa)
    } else {
        (None, None, next)
    };
    if sig_alg_tlv.tag != 0x30 {
        return None;
    }
    let sig_alg_oid = read_tlv(sig_alg_tlv.value)?;
    if sig_alg_oid.tag != 0x06 {
        return None;
    }
    let sig_octet = read_tlv(sig_alg_tlv.rest)?;
    if sig_octet.tag != 0x04 {
        return None;
    }

    Some(ParsedSignerInfo {
        serial_hex,
        subject_key_id,
        digest_alg,
        signed_attrs_raw,
        message_digest,
        sig_alg_oid: sig_alg_oid.value,
        sig_alg_params: sig_alg_oid.rest,
        signature: sig_octet.value,
    })
}

pub(crate) fn parse_signed_data(
    cms_der: &[u8],
) -> Option<(Vec<ParsedCertKey<'_>>, ParsedSignerInfo<'_>)> {
    let content_info = read_tlv(cms_der)?;
    if content_info.tag != 0x30 {
        return None;
    }
    let content_oid = read_tlv(content_info.value)?;
    let explicit = read_tlv(content_oid.rest)?;
    if explicit.tag != 0xA0 {
        return None;
    }
    let signed_data = read_tlv(explicit.value)?;
    if signed_data.tag != 0x30 {
        return None;
    }
    let mut cur = signed_data.value;
    let mut certs = Vec::new();
    let mut last_set: Option<&[u8]> = None;
    while let Some(field) = read_tlv(cur) {
        cur = field.rest;
        if field.tag == 0xA0 {
            let mut cert_cur = field.value;
            while let Some(cert_tlv) = read_tlv(cert_cur) {
                cert_cur = cert_tlv.rest;
                if cert_tlv.tag == 0x30
                    && let Some(parsed) = parse_cert_key(cert_tlv.value)
                {
                    certs.push(parsed);
                }
            }
        } else if field.tag == 0x31 {
            last_set = Some(field.value);
        }
    }
    let si_tlv = read_tlv(last_set?)?;
    if si_tlv.tag != 0x30 {
        return None;
    }
    let signer_info = parse_signer_info(si_tlv.value)?;
    Some((certs, signer_info))
}
