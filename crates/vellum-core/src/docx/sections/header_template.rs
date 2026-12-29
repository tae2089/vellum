//! The text template of a header or footer part: formatting, links, pictures, borders and page
//! fields travel in it as private marks that layout turns back (#2511, #3423, #3430).

use std::collections::HashMap;
use std::fmt::Write as _;

use crate::docx::header_table::{edges, table_rows};
use crate::docx::page_types::HeaderTab;
use crate::docx::sections::header_text::fragment_text;
use crate::docx::sections::settings::measure_pt;
use crate::docx::styles::w_attr;
use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

const MAX_STYLE_DEPTH: usize = 16;
/// The run properties a header shows.
const SHOWN: [&str; 5] = ["b", "i", "u", "color", "sz"];
/// Carried in a header line that does not follow the document's line grid.
const OFF_GRID_MARK: &str = "\u{E00A}!\u{E00B}";

/// One header or footer part as its template.
pub(crate) struct Entry {
    pub(crate) text: String,
    pub(crate) align: String,
    pub(crate) tabs: Option<Vec<Vec<HeaderTab>>>,
    pub(crate) omitted: bool,
}

pub(crate) fn text_run(value: &str) -> String {
    format!("<w:r><w:t>{value}</w:t></w:r>")
}

/// The body of the first `tag` element, or nothing.
pub(crate) fn first_body<'a>(xml: &'a str, tag: &str) -> &'a str {
    find_tag_blocks(xml, tag)
        .into_iter()
        .next()
        .map_or("", |b| split_block(b).1)
}

/// An attribute of the first `tag` element.
pub(crate) fn attr_of<'a>(xml: &'a str, tag: &str, name: &str) -> Option<&'a str> {
    let block = find_tag_blocks(xml, tag).into_iter().next()?;
    w_attr(split_block(block).0, name)
}

fn without_ppr(xml: &str) -> String {
    let mut out = xml.to_string();
    for ppr in find_tag_blocks(xml, "pPr") {
        out = out.replacen(ppr, "", 1);
    }
    out
}

/// The `b`, `i`, `u`, `color` and `sz` elements of a property list, as written.
fn property<'a>(rpr: &'a str, tag: &str) -> Option<&'a str> {
    find_tag_blocks(rpr, tag).into_iter().next()
}

struct Styles<'a> {
    bodies: HashMap<&'a str, &'a str>,
    normal: Option<&'a str>,
    defaults: String,
}

impl<'a> Styles<'a> {
    fn read(xml: &'a str) -> Self {
        let mut bodies = HashMap::new();
        let mut normal = None;
        for style in find_tag_blocks(xml, "style") {
            let (attrs, body) = split_block(style);
            let Some(id) = w_attr(attrs, "styleId") else {
                continue;
            };
            bodies.insert(id, body);
            let default = matches!(w_attr(attrs, "default"), Some("1" | "true" | "on"));
            if default && w_attr(attrs, "type") == Some("paragraph") {
                normal = Some(id);
            }
        }
        let defaults = run_properties(first_body(xml, "rPrDefault"));
        Self {
            bodies,
            normal,
            defaults,
        }
    }

    /// The bodies of a style and its `basedOn` chain, the nearest first.
    fn chain(&self, id: Option<&str>) -> Vec<&'a str> {
        let mut chain = Vec::new();
        let mut id = id;
        while let Some(found) = id
            && chain.len() < MAX_STYLE_DEPTH
            && let Some(body) = self.bodies.get(found)
        {
            chain.push(*body);
            id = attr_of(body, "basedOn", "val");
        }
        chain
    }

    /// Whether the paragraph, itself or by its styles, leaves the grid (#3427).
    fn off_grid(&self, paragraph: &str) -> bool {
        let ppr = first_body(paragraph, "pPr");
        let snaps = |xml: &str| {
            property(xml, "snapToGrid").map(|tag| {
                !matches!(
                    w_attr(split_block(tag).0, "val"),
                    Some("0" | "false" | "off")
                )
            })
        };
        snaps(ppr).or_else(|| {
            self.chain(attr_of(ppr, "pStyle", "val"))
                .into_iter()
                .find_map(|body| snaps(first_body(body, "pPr")))
        }) == Some(false)
    }
}

fn run_properties(xml: &str) -> String {
    first_body(&without_ppr(xml), "rPr").to_string()
}

/// Adds to a run what its styles state and the run itself does not; earlier sources win.
fn inherit(run: &str, sources: &[String]) -> String {
    let own = first_body(run, "rPr");
    let added: String = SHOWN
        .iter()
        .filter(|tag| property(own, tag).is_none())
        .filter_map(|tag| sources.iter().find_map(|source| property(source, tag)))
        .collect();
    if added.is_empty() {
        return run.to_string();
    }
    if run.contains("</w:rPr>") {
        return run.replacen("</w:rPr>", &format!("{added}</w:rPr>"), 1);
    }
    match run.find('>') {
        Some(open) => format!(
            "{}<w:rPr>{added}</w:rPr>{}",
            &run[..=open],
            &run[open + 1..]
        ),
        None => run.to_string(),
    }
}

/// Writes onto each run what its character style, its paragraph style (or the default one)
/// and the document defaults state (#3423, #3710).
fn inherit_styles(xml: &str, styles: &Styles<'_>) -> String {
    let mut out = xml.to_string();
    for paragraph in find_tag_blocks(xml, "p") {
        let ppr = first_body(paragraph, "pPr");
        let own = styles.chain(attr_of(ppr, "pStyle", "val").or(styles.normal));
        let mut changed = paragraph.to_string();
        for run in find_tag_blocks(paragraph, "r") {
            let named = attr_of(first_body(run, "rPr"), "rStyle", "val");
            let mut sources: Vec<String> = styles
                .chain(named)
                .into_iter()
                .chain(own.iter().copied())
                .map(run_properties)
                .collect();
            sources.push(styles.defaults.clone());
            let inherited = inherit(run, &sources);
            if inherited != run {
                changed = changed.replacen(run, &inherited, 1);
            }
        }
        out = out.replacen(paragraph, &changed, 1);
    }
    out
}

/// `b;i;u;color;size` of the formatting a run states.
fn run_format(rpr: &str) -> String {
    let on = |tag| {
        property(rpr, tag).is_some_and(|p| {
            !matches!(
                w_attr(split_block(p).0, "val"),
                Some("0" | "false" | "off" | "none")
            )
        })
    };
    let flag = |tag| if on(tag) { "1" } else { "" };
    let color = attr_of(rpr, "color", "val")
        .filter(|c| c.len() == 6 && c.bytes().all(|b| b.is_ascii_hexdigit()))
        .map_or_else(String::new, str::to_ascii_lowercase);
    let size = attr_of(rpr, "sz", "val")
        .and_then(|v| v.parse::<u32>().ok())
        .map_or_else(String::new, |half| (f64::from(half) / 2.0).to_string());
    let spec = [flag("b"), flag("i"), flag("u"), &color, &size].join(";");
    if spec == ";;;;" { String::new() } else { spec }
}

/// A picture run becomes a mark with its part path and size in points.
fn picture_mark(run: &str, rels: &HashMap<String, SheetRel>) -> Option<String> {
    let blip = find_tag_blocks(run, "blip").into_iter().next()?;
    let id = find_attr(split_block(blip).0, "r:embed")?;
    let path = &rels.get(id)?.target;
    let extent = find_tag_blocks(run, "extent").into_iter().next()?;
    let points = |name| {
        find_attr(split_block(extent).0, name)
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .map_or(0.0, |v| v / 12700.0)
    };
    // A floating picture keeps its anchor, so layout can place it outside the line.
    let floating = find_tag_blocks(run, "anchor")
        .into_iter()
        .next()
        .map_or_else(String::new, |anchor| {
            let open = anchor.find('>').map_or("", |i| &anchor[..=i]);
            let positions: String = ["positionH", "positionV"]
                .iter()
                .filter_map(|tag| property(anchor, tag))
                .collect();
            // The wrap is kept for layout, which makes room in the body for it (#3465).
            let wrap = ["wrapSquare", "wrapTight", "wrapThrough", "wrapTopAndBottom"]
                .iter()
                .find_map(|tag| property(anchor, tag))
                .unwrap_or("<wp:wrapNone/>");
            uri_component(&format!("{open}{positions}{wrap}</wp:anchor>"))
        });
    Some(text_run(&format!(
        "\u{E008}{path}|{}|{}|{floating}\u{E009}",
        points("cx"),
        points("cy")
    )))
}

/// `encodeURIComponent`.
fn uri_component(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(char::from(byte));
        } else {
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

fn mark_runs(xml: &str, rels: &HashMap<String, SheetRel>) -> String {
    let mut out = String::with_capacity(xml.len());
    let mut rest = xml;
    for run in find_tag_blocks(xml, "r") {
        let Some(at) = rest.find(run) else { continue };
        out.push_str(&rest[..at]);
        rest = &rest[at + run.len()..];
        if run.contains("<a:blip") {
            out.push_str(&picture_mark(run, rels).unwrap_or_else(|| run.to_string()));
            continue;
        }
        let format = run_format(first_body(run, "rPr"));
        // A field's number is drawn with the format of the run that opens it.
        let shown = !find_tag_blocks(run, "t").is_empty() || run.contains("fldChar");
        if format.is_empty() || !shown {
            out.push_str(run);
        } else {
            out.push_str(&text_run(&format!("\u{E005}{format}\u{E006}")));
            out.push_str(run);
            out.push_str(&text_run("\u{E005}\u{E006}"));
        }
    }
    out.push_str(rest);
    out
}

fn mark_paragraph_borders(xml: &str) -> String {
    let mut out = xml.to_string();
    for ppr in find_tag_blocks(xml, "pPr") {
        let lines = edges(first_body(ppr, "pBdr"), &["top", "bottom", "left", "right"]);
        if !lines.is_empty() {
            let mark = text_run(&format!("\u{E00A}|{}\u{E00B}", lines.join(",")));
            out = out.replacen(ppr, &format!("{ppr}{mark}"), 1);
        }
    }
    out
}

/// The stops a `w:tabs` block names, `w:val="clear"` ones included.
fn tab_patch(ppr: &str) -> Vec<(HeaderTab, bool, bool)> {
    let tabs = first_body(ppr, "tabs");
    find_tag_blocks(tabs, "tab")
        .into_iter()
        .filter_map(|tab| {
            let attrs = split_block(tab).0;
            let val = w_attr(attrs, "val").unwrap_or("left").to_ascii_lowercase();
            if val == "num" {
                return None;
            }
            let pos_pt = measure_pt(attrs, "pos").filter(|v| *v > 0.0)?;
            let align = match val.as_str() {
                "center" | "right" | "decimal" => val.clone(),
                _ => "left".to_string(),
            };
            let leader = w_attr(attrs, "leader").unwrap_or("").to_ascii_lowercase();
            let leader = match leader.as_str() {
                "middledot" => Some("middleDot".to_string()),
                found @ ("dot" | "hyphen" | "underscore" | "heavy") => Some(found.to_string()),
                _ => None,
            };
            let stop = HeaderTab {
                pos_pt,
                align,
                leader,
                relative: None,
            };
            Some((stop, val == "bar", val == "clear"))
        })
        .collect()
}

/// The drawn stops of one property list, left to right.
pub(crate) fn header_tabs_of(ppr: &str) -> Vec<HeaderTab> {
    let mut stops: Vec<HeaderTab> = tab_patch(ppr)
        .into_iter()
        .filter(|(_, bar, clear)| !bar && !clear)
        .map(|(stop, _, _)| stop)
        .collect();
    stops.sort_by(|a, b| a.pos_pt.total_cmp(&b.pos_pt));
    stops
}

fn position_tab_stops(paragraph: &str) -> impl Iterator<Item = HeaderTab> {
    find_tag_blocks(paragraph, "ptab")
        .into_iter()
        .filter_map(|tab| {
            let align = w_attr(split_block(tab).0, "alignment")?;
            (align == "center" || align == "right").then(|| HeaderTab {
                pos_pt: if align == "center" { 0.5 } else { 1.0 },
                align: align.to_string(),
                leader: None,
                relative: Some(true),
            })
        })
}

/// Tab stops of one header paragraph: the style chain first, then its own (#2510).
fn tab_stops(paragraph: &str, styles: &Styles<'_>) -> Vec<HeaderTab> {
    let ppr = first_body(paragraph, "pPr");
    let chain = styles.chain(attr_of(ppr, "pStyle", "val"));
    let mut stops: Vec<HeaderTab> = Vec::new();
    for props in chain
        .iter()
        .rev()
        .map(|body| first_body(body, "pPr"))
        .chain([ppr])
    {
        for (stop, bar, clear) in tab_patch(props) {
            let same = |s: &HeaderTab| (s.pos_pt - stop.pos_pt).abs() < 1e-9;
            if clear {
                stops.retain(|s| !same(s));
            } else if !bar {
                stops.retain(|s| !same(s));
                stops.push(stop);
            }
        }
    }
    stops.sort_by(|a, b| a.pos_pt.total_cmp(&b.pos_pt));
    stops.extend(position_tab_stops(paragraph));
    stops
}

/// Shapes, text boxes and embedded objects still have no place in a header.
fn drops_content(xml: &str) -> bool {
    // A text watermark is a `w:pict` too, but it is drawn.
    let mut content = xml.to_string();
    for pict in find_tag_blocks(xml, "pict") {
        if !find_tag_blocks(pict, "textpath").is_empty() {
            content = content.replacen(pict, "", 1);
        }
    }
    !find_tag_blocks(&content, "pict").is_empty()
        || !find_tag_blocks(&content, "object").is_empty()
        || find_tag_blocks(&content, "drawing")
            .iter()
            .any(|d| !d.contains("<a:blip"))
}

fn align_of(value: &str) -> Option<&'static str> {
    match value {
        "left" | "start" => Some("left"),
        "center" => Some("center"),
        "right" | "end" => Some("right"),
        "both" | "distribute" => Some("justify"),
        _ => None,
    }
}

/// The template of a part (without `mc:Fallback` content): each paragraph on its own line.
pub(crate) fn header_entry(xml: &str, styles_xml: &str, rels: &HashMap<String, SheetRel>) -> Entry {
    let omitted = drops_content(xml);
    let styles = Styles::read(styles_xml);
    let mut inherited = if styles_xml.is_empty() {
        xml.to_string()
    } else {
        inherit_styles(xml, &styles)
    };
    for table in find_tag_blocks(&inherited.clone(), "tbl") {
        inherited = inherited.replacen(table, &table_rows(table), 1);
    }
    let clean = mark_runs(&mark_paragraph_borders(&inherited), rels);
    let paragraphs = find_tag_blocks(&clean, "p");
    let mut align = "left";
    let mut lines = Vec::new();
    let mut tabs = Vec::new();
    for paragraph in &paragraphs {
        if lines.is_empty()
            && let Some(found) = attr_of(paragraph, "jc", "val").and_then(align_of)
        {
            align = found;
        }
        let text = fragment_text(split_block(paragraph).1, rels);
        if text.is_empty() {
            continue;
        }
        let mark = if styles.off_grid(paragraph) {
            OFF_GRID_MARK
        } else {
            ""
        };
        tabs.push(if text.contains('\t') {
            tab_stops(paragraph, &styles)
        } else {
            Vec::new()
        });
        lines.push(format!("{mark}{text}"));
    }
    let text = if paragraphs.is_empty() {
        fragment_text(&clean, rels)
    } else {
        lines.join("\n")
    };
    Entry {
        align: align.to_string(),
        tabs: text.contains('\t').then_some(tabs),
        text,
        omitted,
    }
}
