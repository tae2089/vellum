//! DOCX theme color and font resolver matching `docx-table/theme.ts` (#2474, #2754, #4072).

use std::collections::HashMap;

use crate::pptx::theme::split_block;
use crate::xlsx::drawing_anchor::find_tag_blocks;
use crate::xml_stream::find_attr;

#[path = "theme_rewrite.rs"]
mod theme_rewrite;
pub(crate) use theme_rewrite::apply_docx_theme;

const SCHEME: [&str; 12] = [
    "dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6",
    "hlink", "folHlink",
];

pub(super) fn color_alias(name: &str) -> &str {
    match name {
        "dark1" | "text1" | "tx1" => "dk1",
        "light1" | "background1" | "bg1" => "lt1",
        "dark2" | "text2" | "tx2" => "dk2",
        "light2" | "background2" | "bg2" => "lt2",
        "hyperlink" => "hlink",
        "followedHyperlink" => "folHlink",
        other => other,
    }
}

#[derive(Debug, Default)]
pub(crate) struct DocxTheme {
    pub(super) colors: HashMap<String, String>,
    pub(super) fonts: HashMap<String, String>,
    pub(super) script_fonts: HashMap<(String, String), String>,
    pub(super) default_ea_lang: Option<String>,
}

impl DocxTheme {
    pub(crate) fn set_default_ea_lang(&mut self, lang: Option<String>) {
        self.default_ea_lang = lang;
    }
}

/// Extracts `<w:themeFontLang w:eastAsia="..."/>` from `word/settings.xml`.
#[must_use]
pub(crate) fn extract_settings_ea_lang(settings_xml: Option<&str>) -> Option<String> {
    let xml = settings_xml?;
    let blk = find_tag_blocks(xml, "themeFontLang").into_iter().next()?;
    let a = split_block(blk).0;
    find_attr(a, "w:eastAsia")
        .or_else(|| find_attr(a, "eastAsia"))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn lang_to_ooxml_script(lang: &str) -> Option<&'static str> {
    let lower = lang.trim().to_ascii_lowercase();
    if lower.starts_with("ko") {
        Some("Hang")
    } else if lower.starts_with("ja") {
        Some("Jpan")
    } else if lower.starts_with("zh-tw")
        || lower.starts_with("zh-hk")
        || lower.starts_with("zh-hant")
    {
        Some("Hant")
    } else if lower.starts_with("zh") {
        Some("Hans")
    } else {
        None
    }
}

fn pick_typeface(xml: &str, tag: &str) -> Option<String> {
    let blk = find_tag_blocks(xml, tag).into_iter().next()?;
    let tf = find_attr(split_block(blk).0, "typeface")?.trim();
    (!tf.is_empty()).then(|| tf.to_string())
}

fn norm_hex6(raw: &str) -> Option<String> {
    let s = raw.trim().trim_start_matches('#');
    if s.len() != 6 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(s.to_ascii_lowercase())
}

pub(super) fn resolve_theme_font<'a>(
    theme: &'a DocxTheme,
    key: &str,
    lang: Option<&str>,
) -> Option<&'a str> {
    if let Some(script) = lang.and_then(lang_to_ooxml_script)
        && let Some(kind) = key.strip_suffix("EastAsia")
        && let Some(f) = theme
            .script_fonts
            .get(&(kind.to_string(), script.to_string()))
    {
        return Some(f.as_str());
    }
    theme.fonts.get(key).map(String::as_str)
}

#[must_use]
pub(crate) fn parse_docx_theme(theme_xml: &str) -> DocxTheme {
    let mut theme = DocxTheme::default();
    if let Some(scheme) = find_tag_blocks(theme_xml, "clrScheme").into_iter().next() {
        let sb = split_block(scheme).1;
        for name in SCHEME {
            let Some(entry) = find_tag_blocks(sb, name).into_iter().next() else {
                continue;
            };
            let eb = split_block(entry).1;
            let raw = find_tag_blocks(eb, "srgbClr")
                .into_iter()
                .next()
                .and_then(|b| find_attr(split_block(b).0, "val"))
                .or_else(|| {
                    find_tag_blocks(eb, "sysClr")
                        .into_iter()
                        .next()
                        .and_then(|b| find_attr(split_block(b).0, "lastClr"))
                });
            if let Some(hex) = raw.and_then(norm_hex6) {
                theme.colors.insert(name.to_string(), hex);
            }
        }
    }
    for (tag, kind) in [("majorFont", "major"), ("minorFont", "minor")] {
        let Some(blk) = find_tag_blocks(theme_xml, tag).into_iter().next() else {
            continue;
        };
        let body = split_block(blk).1;
        if let Some(latin) = pick_typeface(body, "latin") {
            theme.fonts.insert(format!("{kind}Ascii"), latin.clone());
            theme.fonts.insert(format!("{kind}HAnsi"), latin);
        }
        let mut script_ea: Option<String> = None;
        for f in find_tag_blocks(body, "font") {
            let a = split_block(f).0;
            if let (Some(script), Some(tf)) = (
                find_attr(a, "script")
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
                find_attr(a, "typeface")
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
            ) {
                theme
                    .script_fonts
                    .insert((kind.to_string(), script.to_string()), tf.to_string());
                if script == "Hang" {
                    script_ea = Some(tf.to_string());
                }
            }
        }
        let ea = pick_typeface(body, "ea").or(script_ea);
        if let Some(e) = ea {
            theme.fonts.insert(format!("{kind}EastAsia"), e);
        }
        if let Some(cs) = pick_typeface(body, "cs") {
            theme.fonts.insert(format!("{kind}Bidi"), cs);
        }
    }
    theme
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_docx_theme_east_asia_font_by_lang() {
        let theme_xml = r#"<a:theme><a:themeElements><a:fontScheme>
          <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/>
            <a:font script="Jpan" typeface="MS Mincho"/>
            <a:font script="Hang" typeface="Malgun Gothic"/>
          </a:minorFont></a:fontScheme></a:themeElements></a:theme>"#;
        let theme = parse_docx_theme(theme_xml);
        let out_ja = apply_docx_theme(
            r#"<w:rFonts w:eastAsiaTheme="minorEastAsia" w:lang="ja-JP"/>"#,
            &theme,
        );
        assert!(out_ja.contains(r#"w:eastAsia="MS Mincho""#));
        let out_sib = apply_docx_theme(
            r#"<w:rPr><w:rFonts w:eastAsiaTheme="minorEastAsia"/><w:lang w:eastAsia="ja-JP"/></w:rPr>"#,
            &theme,
        );
        assert!(out_sib.contains(r#"w:eastAsia="MS Mincho""#));
        let out_def = apply_docx_theme(r#"<w:rFonts w:eastAsiaTheme="minorEastAsia"/>"#, &theme);
        assert!(out_def.contains(r#"w:eastAsia="Malgun Gothic""#));
    }
}
