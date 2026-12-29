//! XML entity decoding and XMP metadata string scrubbing helpers (#3957).

use std::collections::BTreeSet;

use super::text_scrub::scrub_redacted_tokens_from_text;

fn decode_xml_entities(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut i = 0usize;
    while let Some(rel) = raw[i..].find('&') {
        out.push_str(&raw[i..i + rel]);
        let start = i + rel;
        let Some(semi) = raw[start..].find(';') else {
            out.push_str(&raw[start..]);
            return out;
        };
        let ent = &raw[start + 1..start + semi];
        if let Some(hex) = ent.strip_prefix("#x").or_else(|| ent.strip_prefix("#X"))
            && let Ok(cp) = u32::from_str_radix(hex, 16)
            && let Some(ch) = char::from_u32(cp)
        {
            out.push(ch);
        } else if let Some(dec) = ent.strip_prefix('#')
            && let Ok(cp) = dec.parse::<u32>()
            && let Some(ch) = char::from_u32(cp)
        {
            out.push(ch);
        } else {
            match ent {
                "quot" => out.push('"'),
                "apos" => out.push('\''),
                "lt" => out.push('<'),
                "gt" => out.push('>'),
                "amp" => out.push('&'),
                _ => {
                    out.push('&');
                    out.push_str(ent);
                    out.push(';');
                }
            }
        }
        i = start + semi + 1;
    }
    out.push_str(&raw[i..]);
    out
}

fn escape_xml_text(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn scrub_between(
    input: &str,
    open: &str,
    close: u8,
    tokens: &[String],
    matched: &mut BTreeSet<String>,
) -> String {
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    while let Some(rel) = input[i..].find(open) {
        let pos = i + rel;
        out.push_str(&input[i..pos + open.len()]);
        let inner_start = pos + open.len();
        let Some(end_rel) = input[inner_start..].bytes().position(|b| b == close) else {
            out.push_str(&input[inner_start..]);
            return out;
        };
        let inner = &input[inner_start..inner_start + end_rel];
        if !inner.is_empty() || close != b'<' {
            let decoded = decode_xml_entities(inner);
            let (next_txt, hits) = scrub_redacted_tokens_from_text(&decoded, tokens);
            if hits.is_empty() {
                out.push_str(inner);
            } else {
                for h in hits {
                    matched.insert(h);
                }
                out.push_str(&escape_xml_text(&next_txt));
            }
        }
        i = inner_start + end_rel;
    }
    out.push_str(&input[i..]);
    out
}

pub(crate) fn scrub_xmp_xml_text(xml: &str, tokens: &[String]) -> (String, Vec<String>) {
    let mut matched = BTreeSet::new();
    let s1 = scrub_between(xml, ">", b'<', tokens, &mut matched);
    let s2 = scrub_between(&s1, "=\"", b'"', tokens, &mut matched);
    let s3 = scrub_between(&s2, "='", b'\'', tokens, &mut matched);
    (s3, matched.into_iter().collect())
}
