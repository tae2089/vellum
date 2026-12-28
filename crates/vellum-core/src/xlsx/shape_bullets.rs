//! Worksheet shape bullet & list-style reader (`a:lstStyle`, `a:buAutoNum`, `a:buChar`, `a:buBlip`) (#3403, #3758, #3875).

use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::drawing_shape::json_f64;
use crate::xlsx::zip::ZipEntryMeta;
use crate::xml_stream::{decode_entities_bounded, find_attr};

fn split_block(block: &str) -> (&str, &str) {
    let Some(gt) = block.find('>') else {
        return ("", "");
    };
    let head = &block[..gt];
    let attrs = head
        .find(|c: char| c.is_ascii_whitespace())
        .map_or("", |i| &head[i..]);
    let rest = &block[gt + 1..];
    let body = rest.rfind("</").map_or("", |end| &rest[..end]);
    (attrs, body)
}

fn find_first_tag<'a>(xml: &'a str, tags: &[&str]) -> Option<(&'static str, &'a str, &'a str)> {
    let mut best: Option<(usize, &'static str, &'a str, &'a str)> = None;
    for &t in tags {
        if let Some(blk) = find_tag_blocks(xml, t).into_iter().next()
            && let Some(pos) = xml.find(blk)
            && best.as_ref().is_none_or(|b| pos < b.0)
        {
            let (a, body) = split_block(blk);
            let static_tag = match t {
                "buNone" => "buNone",
                "buChar" => "buChar",
                "buAutoNum" => "buAutoNum",
                "buBlip" => "buBlip",
                "buSzTx" => "buSzTx",
                "buSzPct" => "buSzPct",
                "buSzPts" => "buSzPts",
                _ => "",
            };
            best = Some((pos, static_tag, a, body));
        }
    }
    best.map(|(_, t, a, b)| (t, a, b))
}

fn find_in_scopes<'a>(
    scopes: &[&'a str],
    tags: &[&str],
) -> Option<(&'static str, &'a str, &'a str, bool)> {
    for (idx, scope) in scopes.iter().enumerate() {
        if scope.is_empty() {
            continue;
        }
        if let Some((tag, attrs, body)) = find_first_tag(scope, tags) {
            return Some((tag, attrs, body, idx == 0));
        }
    }
    None
}

fn format_alpha(n: u32, upper: bool) -> String {
    let base = if upper { b'A' } else { b'a' };
    let idx = (n.saturating_sub(1) % 26) as u8;
    let rep = ((n.saturating_sub(1) / 26) + 1).min(128) as usize;
    std::iter::repeat_n((base + idx) as char, rep).collect()
}

fn format_roman(mut n: u32, upper: bool) -> String {
    if n == 0 || n > 3999 {
        return n.to_string();
    }
    let table = [
        (1000, "M"),
        (900, "CM"),
        (500, "D"),
        (400, "CD"),
        (100, "C"),
        (90, "XC"),
        (50, "L"),
        (40, "XL"),
        (10, "X"),
        (9, "IX"),
        (5, "V"),
        (4, "IV"),
        (1, "I"),
    ];
    let mut s = String::new();
    for (val, sym) in table {
        while n >= val {
            s.push_str(sym);
            n -= val;
        }
    }
    if upper { s } else { s.to_ascii_lowercase() }
}

fn format_autonum(kind: &str, n: u32) -> String {
    match kind {
        "arabicPlain" => format!("{n}"),
        "arabicParenR" => format!("{n})"),
        "arabicParenBoth" => format!("({n})"),
        "alphaLcPeriod" => format!("{}.", format_alpha(n, false)),
        "alphaUcPeriod" => format!("{}.", format_alpha(n, true)),
        "alphaLcParenR" => format!("{})", format_alpha(n, false)),
        "alphaUcParenR" => format!("{})", format_alpha(n, true)),
        "alphaLcParenBoth" => format!("({})", format_alpha(n, false)),
        "alphaUcParenBoth" => format!("({})", format_alpha(n, true)),
        "romanLcPeriod" => format!("{}.", format_roman(n, false)),
        "romanUcPeriod" => format!("{}.", format_roman(n, true)),
        "romanLcParenR" => format!("{})", format_roman(n, false)),
        "romanUcParenR" => format!("{})", format_roman(n, true)),
        "romanLcParenBoth" => format!("({})", format_roman(n, false)),
        "romanUcParenBoth" => format!("({})", format_roman(n, true)),
        _ => format!("{n}."),
    }
}

#[derive(Debug)]
pub struct ShapeBulletReader<'a> {
    default_ppr: String,
    levels: [String; 9],
    counters: HashMap<usize, u32>,
    types: HashMap<usize, String>,
    draw_rels: &'a HashMap<String, String>,
    entries: &'a [ZipEntryMeta],
}

impl<'a> ShapeBulletReader<'a> {
    #[must_use]
    pub fn new(
        tx_body_xml: &str,
        draw_rels: &'a HashMap<String, String>,
        entries: &'a [ZipEntryMeta],
    ) -> Self {
        let mut default_ppr = String::new();
        let mut levels: [String; 9] = Default::default();
        if let Some(lst) = find_tag_blocks(tx_body_xml, "lstStyle").into_iter().next() {
            let (_, body) = split_block(lst);
            if let Some(d) = find_tag_blocks(body, "defPPr").into_iter().next() {
                default_ppr = split_block(d).1.to_string();
            }
            for (i, slot) in levels.iter_mut().enumerate() {
                let tag = format!("lvl{}pPr", i + 1);
                if let Some(lvl) = find_tag_blocks(body, &tag).into_iter().next() {
                    *slot = split_block(lvl).1.to_string();
                }
            }
        }
        Self {
            default_ppr,
            levels,
            counters: HashMap::new(),
            types: HashMap::new(),
            draw_rels,
            entries,
        }
    }

    pub fn next_for_paragraph(&mut self, p_body: &str) -> (Option<String>, Option<Value>) {
        let ppr = find_tag_blocks(p_body, "pPr")
            .into_iter()
            .next()
            .map(split_block);
        let level = ppr
            .and_then(|(a, _)| find_attr(a, "lvl"))
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(0)
            .min(8);
        let direct = ppr.map_or("", |(_, b)| b);
        let scopes = [
            direct,
            self.levels[level].as_str(),
            self.default_ppr.as_str(),
        ];
        let marker = find_in_scopes(&scopes, &["buNone", "buChar", "buAutoNum", "buBlip"]);
        if let Some(("buAutoNum", attrs, _, is_direct)) = marker {
            let kind = find_attr(attrs, "type").unwrap_or("arabicPeriod");
            let written = find_attr(attrs, "startAt")
                .and_then(|s| s.parse::<u32>().ok())
                .filter(|&v| (1..=32_767).contains(&v));
            self.counters.retain(|&k, _| k <= level);
            self.types.retain(|&k, _| k <= level);
            let same_type = self.types.get(&level).is_some_and(|t| t == kind);
            let next_val = if is_direct || !same_type {
                if let Some(start) = written {
                    start
                } else if same_type {
                    self.counters.get(&level).copied().unwrap_or(0) + 1
                } else {
                    1
                }
            } else {
                self.counters.get(&level).copied().unwrap_or(0) + 1
            };
            self.counters.insert(level, next_val);
            self.types.insert(level, kind.to_string());
            return (Some(format_autonum(kind, next_val)), None);
        }
        self.counters.retain(|&k, _| k < level);
        self.types.retain(|&k, _| k < level);
        if let Some(("buChar", attrs, _, _)) = marker {
            let raw = find_attr(attrs, "char").unwrap_or("");
            let mut budget = 0usize;
            let dec = decode_entities_bounded(raw, &mut budget).unwrap_or_else(|_| raw.to_string());
            if !dec.is_empty() {
                return (Some(dec), None);
            }
        } else if let Some(("buBlip", _, body, _)) = marker {
            let embed = find_tag_blocks(body, "blip")
                .into_iter()
                .next()
                .and_then(|b| {
                    let a = split_block(b).0;
                    find_attr(a, "r:embed").or_else(|| find_attr(a, "embed"))
                });
            let path = embed
                .and_then(|id| self.draw_rels.get(id))
                .filter(|t| t.to_ascii_lowercase().starts_with("xl/media/"))
                .and_then(|t| self.entries.iter().find(|e| e.name.eq_ignore_ascii_case(t)))
                .map(|e| e.name.clone());
            let scale = match find_in_scopes(&scopes, &["buSzTx", "buSzPct", "buSzPts"]) {
                Some(("buSzPct", sa, _, _)) => find_attr(sa, "val")
                    .and_then(|s| s.parse::<f64>().ok())
                    .map(|v| (v / 100_000.0).min(4.0))
                    .filter(|v| v.is_finite() && *v > 0.0)
                    .unwrap_or(1.0),
                _ => 1.0,
            };
            let mut pic = Map::new();
            if let Some(p) = path {
                pic.insert("path".into(), Value::String(p));
            }
            pic.insert("scale".into(), json_f64(scale));
            return (None, Some(Value::Object(pic)));
        }
        (None, None)
    }
}
