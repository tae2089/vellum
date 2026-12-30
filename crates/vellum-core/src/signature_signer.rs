#[path = "signature_signer_verify.rs"]
mod verify;

pub(crate) use verify::{EvaluatedCms, evaluate_cms_unified};

use crate::cms_parse::{
    DigestAlg, OID_SHA256, OID_SHA384, OID_SHA512, PublicKeyMaterial, parse_spki,
};
use crate::x509::{X509CertificateInfo, parse_x509_certificate, read_tlv};

const OID_SIGNED_DATA: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x07, 0x02];
const OID_MESSAGE_DIGEST: &[u8] = &[0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x09, 0x04];
const OID_SUBJECT_KEY_ID: &[u8] = &[0x55, 0x1D, 0x0E];

/// Standard RFC 5652 §5.3 `SignerIdentifier` CHOICE.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SignerId<'a> {
    IssuerAndSerial {
        issuer_der: &'a [u8],
        serial_bytes: &'a [u8],
    },
    SubjectKeyIdentifier(&'a [u8]),
}

/// Parsed CMS certificate retaining exact DER identifiers alongside metadata and SPKI key.
pub(super) struct ParsedCmsCert<'a> {
    pub(super) issuer_der: &'a [u8],
    pub(super) subject_der: &'a [u8],
    pub(super) serial_bytes: &'a [u8],
    pub(super) ski: Option<&'a [u8]>,
    pub(super) key: Option<PublicKeyMaterial<'a>>,
    pub(super) info: X509CertificateInfo,
}

pub(super) struct ParsedCmsSigner<'a> {
    pub(super) sid: SignerId<'a>,
    pub(super) digest_alg: DigestAlg,
    pub(super) signed_attrs_raw: Option<&'a [u8]>,
    pub(super) message_digest: Option<&'a [u8]>,
    pub(super) sig_alg_oid: &'a [u8],
    pub(super) sig_alg_params: &'a [u8],
    pub(super) signature: &'a [u8],
}

pub(super) enum SignerParseResult<'a> {
    Single(ParsedCmsSigner<'a>),
    Ambiguous,
    UnknownIdentifier,
}

pub(super) struct ParsedCmsDocument<'a> {
    pub(super) certs: Vec<ParsedCmsCert<'a>>,
    pub(super) signer: SignerParseResult<'a>,
}

/// Single authoritative signer certificate selection shared by crypto verify, display, and trust.
pub(super) enum SignerSelection<'a> {
    Selected {
        idx: usize,
        cert: &'a ParsedCmsCert<'a>,
        signer: &'a ParsedCmsSigner<'a>,
    },
    Ambiguous,
    NotFound,
    UnknownIdentifier,
}

fn extract_subject_key_id(tbs_rest: &[u8]) -> Option<&[u8]> {
    let mut cur = tbs_rest;
    while let Some(item) = read_tlv(cur) {
        cur = item.rest;
        if item.tag != 0xA3 {
            continue;
        }
        let exts_seq = read_tlv(item.value)?;
        if exts_seq.tag != 0x30 {
            return None;
        }
        let mut ext_cur = exts_seq.value;
        while let Some(ext) = read_tlv(ext_cur) {
            ext_cur = ext.rest;
            if ext.tag != 0x30 {
                continue;
            }
            let Some(oid) = read_tlv(ext.value) else {
                continue;
            };
            if oid.tag != 0x06 || oid.value != OID_SUBJECT_KEY_ID {
                continue;
            }
            let mut next = read_tlv(oid.rest);
            if let Some(ref maybe_crit) = next
                && maybe_crit.tag == 0x01
            {
                next = read_tlv(maybe_crit.rest);
            }
            let ext_val = next?;
            if ext_val.tag != 0x04 {
                return None;
            }
            let inner = read_tlv(ext_val.value)?;
            return (inner.tag == 0x04).then_some(inner.value);
        }
        return None;
    }
    None
}

fn parse_cms_cert(full_der: &[u8]) -> Option<ParsedCmsCert<'_>> {
    let cert_seq = read_tlv(full_der)?;
    if cert_seq.tag != 0x30 {
        return None;
    }
    let tbs = read_tlv(cert_seq.value)?;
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
    if sig_alg.tag != 0x30 {
        return None;
    }
    let issuer_src = sig_alg.rest;
    let issuer = read_tlv(issuer_src)?;
    if issuer.tag != 0x30 {
        return None;
    }
    let issuer_der = &issuer_src[..issuer_src.len() - issuer.rest.len()];
    let validity = read_tlv(issuer.rest)?;
    if validity.tag != 0x30 {
        return None;
    }
    let subject_src = validity.rest;
    let subject = read_tlv(subject_src)?;
    if subject.tag != 0x30 {
        return None;
    }
    let subject_der = &subject_src[..subject_src.len() - subject.rest.len()];
    let spki = read_tlv(subject.rest)?;
    let key = (spki.tag == 0x30).then(|| parse_spki(spki.value)).flatten();
    let subject_key_id = extract_subject_key_id(subject.rest);
    let info = parse_x509_certificate(full_der)?;
    Some(ParsedCmsCert {
        issuer_der,
        subject_der,
        serial_bytes: serial.value,
        ski: subject_key_id,
        key,
        info,
    })
}

fn parse_digest_alg(alg_id_der: &[u8]) -> Option<DigestAlg> {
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
        return (octet.tag == 0x04).then_some(octet.value);
    }
    None
}

fn parse_signer_id(sid_src: &[u8]) -> Option<(Option<SignerId<'_>>, &[u8])> {
    let sid = read_tlv(sid_src)?;
    let parsed = match sid.tag {
        0x30 => {
            let issuer = read_tlv(sid.value)?;
            if issuer.tag != 0x30 {
                return Some((None, sid.rest));
            }
            let issuer_der = &sid.value[..sid.value.len() - issuer.rest.len()];
            let serial = read_tlv(issuer.rest)?;
            if serial.tag != 0x02 {
                return Some((None, sid.rest));
            }
            Some(SignerId::IssuerAndSerial {
                issuer_der,
                serial_bytes: serial.value,
            })
        }
        0x80 => Some(SignerId::SubjectKeyIdentifier(sid.value)),
        _ => None,
    };
    Some((parsed, sid.rest))
}

fn parse_single_signer_info(si_value: &[u8]) -> Option<SignerParseResult<'_>> {
    let version = read_tlv(si_value)?;
    if version.tag != 0x02 {
        return None;
    }
    let (sid_opt, after_sid) = parse_signer_id(version.rest)?;
    let Some(sid) = sid_opt else {
        return Some(SignerParseResult::UnknownIdentifier);
    };
    let digest_alg_tlv = read_tlv(after_sid)?;
    if digest_alg_tlv.tag != 0x30 {
        return None;
    }
    let digest_alg = parse_digest_alg(digest_alg_tlv.value)?;
    let after_digest = digest_alg_tlv.rest;
    let next = read_tlv(after_digest)?;
    let (signed_attrs_raw, message_digest, sig_alg_tlv) = if next.tag == 0xA0 {
        let raw_len = after_digest.len() - next.rest.len();
        let md = parse_message_digest_attr(next.value);
        let sa = read_tlv(next.rest)?;
        (Some(&after_digest[..raw_len]), md, sa)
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
    Some(SignerParseResult::Single(ParsedCmsSigner {
        sid,
        digest_alg,
        signed_attrs_raw,
        message_digest,
        sig_alg_oid: sig_alg_oid.value,
        sig_alg_params: sig_alg_oid.rest,
        signature: sig_octet.value,
    }))
}

pub(super) fn parse_cms_document(cms_der: &[u8]) -> Option<ParsedCmsDocument<'_>> {
    let content_info = read_tlv(cms_der)?;
    if content_info.tag != 0x30 {
        return None;
    }
    let content_oid = read_tlv(content_info.value)?;
    if content_oid.tag != 0x06 || content_oid.value != OID_SIGNED_DATA {
        return None;
    }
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
                let raw_len = cert_cur.len() - cert_tlv.rest.len();
                if cert_tlv.tag == 0x30
                    && let Some(parsed) = parse_cms_cert(&cert_cur[..raw_len])
                {
                    certs.push(parsed);
                }
                cert_cur = cert_tlv.rest;
            }
        } else if field.tag == 0x31 {
            last_set = Some(field.value);
        }
    }
    let mut si_cur = last_set?;
    let mut signer_infos = Vec::new();
    while let Some(si_tlv) = read_tlv(si_cur) {
        si_cur = si_tlv.rest;
        if si_tlv.tag == 0x30 {
            signer_infos.push(si_tlv.value);
        }
    }
    if signer_infos.is_empty() {
        return None;
    }
    let signer = if signer_infos.len() > 1 {
        SignerParseResult::Ambiguous
    } else {
        parse_single_signer_info(signer_infos[0])?
    };
    Some(ParsedCmsDocument { certs, signer })
}

/// Selects the signer certificate ONCE using full RFC 5652 `SignerIdentifier` equality.
/// Fails closed with `Ambiguous`, `NotFound`, or `UnknownIdentifier` when not uniquely resolved.
pub(super) fn select_signer_cert<'a>(doc: &'a ParsedCmsDocument<'a>) -> SignerSelection<'a> {
    let si = match &doc.signer {
        SignerParseResult::Single(si) => si,
        SignerParseResult::Ambiguous => return SignerSelection::Ambiguous,
        SignerParseResult::UnknownIdentifier => return SignerSelection::UnknownIdentifier,
    };
    let mut matched_idx = None;
    for (idx, cert) in doc.certs.iter().enumerate() {
        let is_match = match si.sid {
            SignerId::IssuerAndSerial {
                issuer_der,
                serial_bytes,
            } => cert.issuer_der == issuer_der && cert.serial_bytes == serial_bytes,
            SignerId::SubjectKeyIdentifier(ski) => cert.ski == Some(ski),
        };
        if is_match {
            if matched_idx.is_some() {
                return SignerSelection::Ambiguous;
            }
            matched_idx = Some(idx);
        }
    }
    match matched_idx {
        Some(idx) => SignerSelection::Selected {
            idx,
            cert: &doc.certs[idx],
            signer: si,
        },
        None => SignerSelection::NotFound,
    }
}
