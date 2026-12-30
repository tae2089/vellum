use super::{
    ParsedCmsCert, ParsedCmsSigner, SignerSelection, parse_cms_document, select_signer_cert,
};
use crate::cms_verify::{CmsVerifyOutcome, SignerCryptoInput, verify_cms_key_signature};
use crate::x509::{
    CertificateChainReport, LtvStatus, X509CertificateInfo, has_catalog_dss, has_doc_timestamp,
    parse_asn1_time,
};
use crate::x509_verify::verify_ordered_chain_crypto;

pub(crate) struct EvaluatedCms {
    pub(crate) outcome: CmsVerifyOutcome,
    pub(crate) indeterminate_signer: bool,
    pub(crate) certificate: Option<X509CertificateInfo>,
    pub(crate) chain_status: String,
    pub(crate) revocation_status: String,
    pub(crate) ltv_enabled: bool,
}

fn verify_selected_signer(
    cert: &ParsedCmsCert<'_>,
    si: &ParsedCmsSigner<'_>,
    part1: &[u8],
    part2: &[u8],
) -> CmsVerifyOutcome {
    let Some(ref key) = cert.key else {
        return CmsVerifyOutcome::Unverified;
    };
    verify_cms_key_signature(
        &SignerCryptoInput {
            key,
            digest_alg: si.digest_alg,
            signed_attrs_raw: si.signed_attrs_raw,
            message_digest: si.message_digest,
            sig_alg_oid: si.sig_alg_oid,
            sig_alg_params: si.sig_alg_params,
            signature: si.signature,
        },
        part1,
        part2,
    )
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

fn evaluate_chain_from_selected_leaf(
    leaf_idx: usize,
    certs: &[ParsedCmsCert<'_>],
    trusted_root_fingerprints: &[&str],
    pdf_bytes: &[u8],
    cms_der: &[u8],
    now_utc: Option<&str>,
) -> CertificateChainReport {
    let has_dss = has_catalog_dss(pdf_bytes);
    let has_timestamp_token = has_doc_timestamp(pdf_bytes, cms_der);
    let ltv = LtvStatus {
        has_dss,
        has_timestamp_token,
        ltv_enabled: has_dss && has_timestamp_token,
    };
    let mut ordered_indices = vec![leaf_idx];
    let mut used = vec![false; certs.len()];
    used[leaf_idx] = true;
    while let Some(&cur_idx) = ordered_indices.last() {
        let issuer_der = certs[cur_idx].issuer_der;
        let next = certs
            .iter()
            .enumerate()
            .position(|(i, c)| !used[i] && c.info.is_ca && c.subject_der == issuer_der);
        let Some(idx) = next else {
            break;
        };
        used[idx] = true;
        ordered_indices.push(idx);
    }
    let ordered: Vec<X509CertificateInfo> = ordered_indices
        .iter()
        .map(|&i| certs[i].info.clone())
        .collect();
    if let Some(now) = now_utc.and_then(parse_asn1_time) {
        for cert in &ordered {
            if let Some(nb) = cert.not_before.as_deref().and_then(parse_asn1_time)
                && now < nb
            {
                return CertificateChainReport {
                    certificates: ordered,
                    chain_status: "not_yet_valid".to_string(),
                    revocation_status: "not_checked".to_string(),
                    ltv,
                };
            }
            if let Some(na) = cert.not_after.as_deref().and_then(parse_asn1_time)
                && now > na
            {
                return CertificateChainReport {
                    certificates: ordered,
                    chain_status: "expired".to_string(),
                    revocation_status: "not_checked".to_string(),
                    ltv,
                };
            }
        }
    }
    let mut linked = ordered_indices.windows(2).all(|pair| {
        certs[pair[0]].issuer_der == certs[pair[1]].subject_der && certs[pair[1]].info.is_ca
    });
    if linked && ordered.len() >= 2 && !cms_der.is_empty() {
        linked = verify_ordered_chain_crypto(&ordered, cms_der);
    }
    let top = &ordered[ordered.len() - 1];
    let root_trusted = !top.fingerprint_sha256.is_empty()
        && trusted_root_fingerprints
            .iter()
            .any(|fp| is_sha256_hex(fp) && fp.eq_ignore_ascii_case(&top.fingerprint_sha256));
    let chain_status = if !linked {
        "broken_chain"
    } else if root_trusted {
        "trusted_ca"
    } else if top.self_signed {
        "self_signed_untrusted"
    } else {
        "untrusted_root"
    };
    CertificateChainReport {
        certificates: ordered,
        chain_status: chain_status.to_string(),
        revocation_status: "not_checked".to_string(),
        ltv,
    }
}

/// Performs single authoritative signer certificate selection using full RFC 5652
/// `SignerIdentifier` matching and passes that exact cert to crypto verification,
/// display metadata, and trust chain evaluation (#1276).
pub(crate) fn evaluate_cms_unified(
    pdf_bytes: &[u8],
    cms_der: &[u8],
    part1: &[u8],
    part2: &[u8],
    trusted_root_fingerprints: &[&str],
    now_utc: Option<&str>,
) -> EvaluatedCms {
    let ltv_enabled = has_catalog_dss(pdf_bytes) && has_doc_timestamp(pdf_bytes, cms_der);
    let Some(doc) = parse_cms_document(cms_der) else {
        return EvaluatedCms {
            outcome: CmsVerifyOutcome::Unverified,
            indeterminate_signer: false,
            certificate: None,
            chain_status: "no_certificate".to_string(),
            revocation_status: "not_checked".to_string(),
            ltv_enabled,
        };
    };
    match select_signer_cert(&doc) {
        SignerSelection::Selected { idx, cert, signer } => {
            let outcome = verify_selected_signer(cert, signer, part1, part2);
            let chain = evaluate_chain_from_selected_leaf(
                idx,
                &doc.certs,
                trusted_root_fingerprints,
                pdf_bytes,
                cms_der,
                now_utc,
            );
            EvaluatedCms {
                outcome,
                indeterminate_signer: false,
                certificate: Some(cert.info.clone()),
                chain_status: chain.chain_status,
                revocation_status: chain.revocation_status,
                ltv_enabled: chain.ltv.ltv_enabled,
            }
        }
        SignerSelection::Ambiguous => EvaluatedCms {
            outcome: CmsVerifyOutcome::Unverified,
            indeterminate_signer: true,
            certificate: None,
            chain_status: "ambiguous_signer".to_string(),
            revocation_status: "not_checked".to_string(),
            ltv_enabled,
        },
        SignerSelection::NotFound => EvaluatedCms {
            outcome: CmsVerifyOutcome::Unverified,
            indeterminate_signer: true,
            certificate: None,
            chain_status: "signer_not_found".to_string(),
            revocation_status: "not_checked".to_string(),
            ltv_enabled,
        },
        SignerSelection::UnknownIdentifier => EvaluatedCms {
            outcome: CmsVerifyOutcome::Unverified,
            indeterminate_signer: true,
            certificate: None,
            chain_status: "indeterminate_signer".to_string(),
            revocation_status: "not_checked".to_string(),
            ltv_enabled,
        },
    }
}
