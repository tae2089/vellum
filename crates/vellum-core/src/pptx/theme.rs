//! PPTX theme color/font parsing, DrawingML color transforms, and fills/backgrounds (#3883).

use std::collections::{HashMap, HashSet};

pub use crate::pptx::theme::color::resolve_drawing_color;
pub use crate::pptx::theme::fill::{parse_gradient_fill, parse_picture_tile};
pub use crate::pptx::theme_extra::parse_pattern_fill;
use crate::pptx::types::PptxGradientFill;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xlsx::links::SheetRel;
use crate::xml_stream::find_attr;

pub(crate) mod color;
pub(crate) mod fill;

#[derive(Debug, Clone, Default)]
pub struct PptxThemeColors {
    pub colors: HashMap<String, String>,
    pub color_map: HashMap<String, String>,
    /// The slots the theme states itself; the others hold defaults.
    pub defined_slots: HashSet<String>,
    pub major_font: Option<String>,
    pub major_ea: Option<String>,
    pub major_cs: Option<String>,
    pub major_scripts: HashMap<String, String>,
    pub minor_font: Option<String>,
    pub minor_ea: Option<String>,
    pub minor_cs: Option<String>,
    pub minor_scripts: HashMap<String, String>,
    /// The theme's whole `a:fmtScheme` element, for style matrix references; empty without one.
    pub format_scheme: std::sync::Arc<str>,
    /// The theme part's relationships, for the pictures of its style entries. Whoever reads the
    /// theme part fills them in.
    pub format_rels: HashMap<String, SheetRel>,
}

impl PptxThemeColors {
    #[must_use]
    pub fn with_defaults() -> Self {
        let mut colors = HashMap::new();
        for (k, v) in [
            ("dk1", "#0f172a"),
            ("tx1", "#0f172a"),
            ("lt1", "#ffffff"),
            ("bg1", "#ffffff"),
            ("dk2", "#1e293b"),
            ("tx2", "#1e293b"),
            ("lt2", "#f1f5f9"),
            ("bg2", "#f1f5f9"),
            ("accent1", "#2563eb"),
            ("accent2", "#f97316"),
            ("accent3", "#10b981"),
            ("accent4", "#8b5cf6"),
            ("accent5", "#06b6d4"),
            ("accent6", "#eab308"),
            ("hlink", "#2563eb"),
            ("folhlink", "#7c3aed"),
        ] {
            colors.insert(k.to_string(), v.to_string());
        }
        Self {
            colors,
            color_map: HashMap::new(),
            defined_slots: HashSet::new(),
            major_font: None,
            major_ea: None,
            major_cs: None,
            major_scripts: HashMap::new(),
            minor_font: None,
            minor_ea: None,
            minor_cs: None,
            minor_scripts: HashMap::new(),
            format_scheme: "".into(),
            format_rels: HashMap::new(),
        }
    }

    #[must_use]
    pub fn resolve_font_token(&self, raw: &str) -> Option<String> {
        crate::pptx::theme_extra::resolve_font_token(self, raw)
    }

    /// Resolves an East Asian theme typeface for an explicit script tag (e.g. `Jpan`, `Hans`, `Hang`),
    /// falling back to `<a:ea>` and finally `Hang` only when unspecified.
    #[must_use]
    pub fn resolve_ea_font(&self, major: bool, script: Option<&str>) -> Option<&str> {
        let (scripts, ea) = if major {
            (&self.major_scripts, self.major_ea.as_deref())
        } else {
            (&self.minor_scripts, self.minor_ea.as_deref())
        };
        if let Some(s) = script
            && let Some(found) = scripts.get(s)
        {
            return Some(found.as_str());
        }
        ea.or_else(|| scripts.get("Hang").map(String::as_str))
    }

    /// The slot a colour name stands for, through the colour map of the slide.
    fn slot<'a>(&'a self, lower: &'a str) -> (&'a str, &'a str) {
        let mapped = self.color_map.get(lower).map_or(lower, String::as_str);
        let key = match mapped {
            "bg1" => "lt1",
            "bg2" => "lt2",
            "tx1" => "dk1",
            "tx2" => "dk2",
            other => other,
        };
        (key, mapped)
    }

    /// A colour the theme states itself, never a default.
    #[must_use]
    pub fn get_defined(&self, name: &str) -> Option<&str> {
        let lower = name.trim().to_ascii_lowercase();
        let (key, _) = self.slot(&lower);
        let stated = self.defined_slots.contains(key);
        self.colors.get(key).filter(|_| stated).map(String::as_str)
    }

    #[must_use]
    pub fn get(&self, name: &str) -> Option<&str> {
        let lower = name.trim().to_ascii_lowercase();
        let (key, mapped) = self.slot(&lower);
        self.colors
            .get(key)
            .or_else(|| self.colors.get(mapped))
            .or_else(|| self.colors.get(&lower))
            .map(String::as_str)
    }
}

pub(crate) fn split_block(block: &str) -> (&str, &str) {
    let Some(gt) = crate::xml_tag_scan::find_xml_tag_end(block, 0) else {
        return ("", "");
    };
    let head = &block[..gt];
    let self_close = head.trim_end().ends_with('/');
    let head_clean = head.trim_end().strip_suffix('/').unwrap_or(head);
    let attrs = head_clean
        .find(|c: char| c.is_ascii_whitespace())
        .map_or("", |i| &head_clean[i..]);
    if self_close {
        return (attrs, "");
    }
    let rest = &block[gt + 1..];
    let body = rest.rfind("</").map_or("", |end| &rest[..end]);
    (attrs, body)
}

/// The bytes of a `#rrggbb` colour.
pub(crate) fn parse_hex_rgb(hex: &str) -> Option<(u8, u8, u8)> {
    let value = u32::from_str_radix(hex.trim().strip_prefix('#')?.get(..6)?, 16).ok()?;
    let [_, r, g, b] = value.to_be_bytes();
    Some((r, g, b))
}

#[must_use]
pub fn parse_theme_xml(xml: &str) -> PptxThemeColors {
    let mut theme = PptxThemeColors::with_defaults();
    if let Some(clr_scheme) = find_tag_blocks(xml, "clrScheme").into_iter().next() {
        let (_, body) = split_block(clr_scheme);
        for name in [
            "dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5",
            "accent6", "hlink", "folHlink",
        ] {
            if let Some(entry) = find_tag_blocks(body, name).into_iter().next()
                && let Some(hex) = resolve_drawing_color(split_block(entry).1, &theme)
            {
                theme.defined_slots.insert(name.to_ascii_lowercase());
                theme.colors.insert(name.to_ascii_lowercase(), hex);
            }
        }
    }
    if let Some(scheme) = find_tag_blocks(xml, "fmtScheme").into_iter().next() {
        theme.format_scheme = scheme.into();
    }
    let pick_tf = |g: &str, t: &str| {
        find_tag_blocks(g, t)
            .into_iter()
            .next()
            .and_then(|b| find_attr(split_block(b).0, "typeface"))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    let collect_scripts = |g: &str| {
        let mut map = HashMap::new();
        for b in find_tag_blocks(g, "font") {
            let a = split_block(b).0;
            if let (Some(script), Some(tf)) = (
                find_attr(a, "script")
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
                find_attr(a, "typeface")
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
            ) {
                map.insert(script.to_string(), tf.to_string());
            }
        }
        map
    };
    if let Some(maj) = find_tag_blocks(xml, "majorFont").into_iter().next() {
        let mb = split_block(maj).1;
        theme.major_font = pick_tf(mb, "latin");
        theme.major_scripts = collect_scripts(mb);
        theme.major_ea = pick_tf(mb, "ea").or_else(|| theme.major_scripts.get("Hang").cloned());
        theme.major_cs = pick_tf(mb, "cs");
    }
    if let Some(min) = find_tag_blocks(xml, "minorFont").into_iter().next() {
        let mb = split_block(min).1;
        theme.minor_font = pick_tf(mb, "latin");
        theme.minor_scripts = collect_scripts(mb);
        theme.minor_ea = pick_tf(mb, "ea").or_else(|| theme.minor_scripts.get("Hang").cloned());
        theme.minor_cs = pick_tf(mb, "cs");
    }
    theme
}

#[must_use]
pub fn parse_slide_background(
    part_xml: &str,
    theme: &PptxThemeColors,
) -> (Option<String>, Option<PptxGradientFill>) {
    let (bg, grad, _) =
        crate::pptx::theme_extra::parse_slide_background_rich(part_xml, theme, &HashMap::new());
    (bg, grad)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_multi_script_theme_fonts() {
        let xml = r#"<a:theme><a:themeElements><a:fontScheme>
          <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/>
            <a:font script="Jpan" typeface="Yu Gothic"/>
            <a:font script="Hans" typeface="Microsoft YaHei"/>
            <a:font script="Hang" typeface="Malgun Gothic"/>
          </a:minorFont></a:fontScheme></a:themeElements></a:theme>"#;
        let t = parse_theme_xml(xml);
        assert_eq!(t.resolve_ea_font(false, Some("Jpan")), Some("Yu Gothic"));
        assert_eq!(
            t.resolve_ea_font(false, Some("Hans")),
            Some("Microsoft YaHei")
        );
        assert_eq!(t.resolve_ea_font(false, None), Some("Malgun Gothic"));
    }
}
