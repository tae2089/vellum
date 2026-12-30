//! Shared Wingdings / Symbol / Webdings Unicode mapping table for PPTX and DOCX (#1667, #4054).

fn lookup_wingdings(cp: u32) -> Option<&'static str> {
    match cp {
        0x2a => Some("✉"),
        0x2d => Some("−"),
        0x6c => Some("●"),
        0x6d | 0xa1 => Some("○"),
        0x6e => Some("■"),
        0x6f => Some("□"),
        0x70 => Some("▢"),
        0x71 => Some("❑"),
        0x72 => Some("❒"),
        0x73 | 0x75 | 0x77 => Some("◆"),
        0x74 => Some("◇"),
        0x76 => Some("❖"),
        0x78 => Some("⌧"),
        0x9f | 0xa0 | 0xa2 | 0xb7 => Some("•"),
        0xa7 => Some("▪"),
        0xa8 => Some("◻"),
        0xab => Some("★"),
        0xd7 | 0xfb => Some("✗"),
        0xd8 => Some("➢"),
        0xdf => Some("←"),
        0xe0 | 0xe8 => Some("➔"),
        0xe1 => Some("↑"),
        0xe2 => Some("↓"),
        0xf0 => Some("⇨"),
        0xfc => Some("✓"),
        0xfd => Some("☒"),
        0xfe => Some("☑"),
        _ => None,
    }
}

fn lookup_wingdings_2(cp: u32) -> Option<&'static str> {
    match cp {
        0x4f => Some("✗"),
        0x50 => Some("✓"),
        0x51 => Some("☒"),
        0x52 => Some("☑"),
        0xa1 => Some("●"),
        0xa2 => Some("▪"),
        0xa3 => Some("■"),
        0xa4 => Some("□"),
        0xa5 => Some("▢"),
        0xa6 => Some("○"),
        0xab => Some("★"),
        0xaf => Some("◆"),
        0xb2 => Some("•"),
        _ => None,
    }
}

fn lookup_wingdings_3(cp: u32) -> Option<&'static str> {
    match cp {
        0x61 => Some("←"),
        0x62 => Some("→"),
        0x63 => Some("↑"),
        0x64 => Some("↓"),
        0x67 => Some("➔"),
        0x68 => Some("➜"),
        0x6c => Some("▸"),
        0x6d => Some("◂"),
        0x6e => Some("▴"),
        0x6f => Some("▾"),
        0x70 => Some("▲"),
        0x71 => Some("▼"),
        0x74 => Some("◀"),
        0x75 => Some("▶"),
        _ => None,
    }
}

fn lookup_symbol(cp: u32) -> Option<&'static str> {
    match cp {
        0x2d => Some("−"),
        0x6f => Some("◦"),
        0xa7 => Some("♣"),
        0xa8 => Some("♦"),
        0xa9 => Some("♥"),
        0xaa => Some("♠"),
        0xae => Some("→"),
        0xb4 => Some("×"),
        0xb7 => Some("•"),
        0xbe => Some("—"),
        0xdc => Some("⇔"),
        0xdd => Some("⇑"),
        0xde => Some("⇒"),
        0xdf => Some("⇓"),
        _ => None,
    }
}

fn lookup_webdings(cp: u32) -> Option<&'static str> {
    match cp {
        0x33 => Some("◂"),
        0x34 => Some("▸"),
        0x35 => Some("▴"),
        0x36 => Some("▾"),
        0x3c => Some("○"),
        0x3d | 0x6e => Some("●"),
        0x61 => Some("✓"),
        0x63 => Some("□"),
        0x67 => Some("■"),
        0x72 => Some("✗"),
        _ => None,
    }
}

/// Maps a Wingdings/Symbol/Webdings codepoint to its Unicode equivalent if known.
#[must_use]
pub(crate) fn lookup_symbol_glyph(cp: u32, font_name: Option<&str>) -> Option<&'static str> {
    let font = font_name.unwrap_or("").trim().to_ascii_lowercase();
    let table_fn: fn(u32) -> Option<&'static str> = match font.as_str() {
        "wingdings" => lookup_wingdings,
        "wingdings 2" => lookup_wingdings_2,
        "wingdings 3" => lookup_wingdings_3,
        "symbol" | "symbol mt" => lookup_symbol,
        "webdings" => lookup_webdings,
        _ if font.contains("wingding") => lookup_wingdings,
        _ => return None,
    };
    let norm = if (0xf000..=0xf0ff).contains(&cp) {
        cp - 0xf000
    } else {
        cp
    };
    table_fn(norm).or_else(|| table_fn(cp))
}

/// Maps Wingdings/Symbol/Webdings bullet characters to Unicode glyphs (#1667).
#[must_use]
pub(crate) fn map_symbol_bullet_char(raw: &str, bu_font: Option<&str>) -> String {
    let Some(ch) = raw.chars().next() else {
        return "•".to_string();
    };
    let cp = ch as u32;
    let font = bu_font.unwrap_or("").trim().to_ascii_lowercase();
    if matches!(
        font.as_str(),
        "wingdings" | "wingdings 2" | "wingdings 3" | "symbol" | "symbol mt" | "webdings"
    ) {
        return lookup_symbol_glyph(cp, bu_font).unwrap_or("•").to_string();
    }
    if (0xe000..=0xf8ff).contains(&cp) {
        "•".to_string()
    } else {
        raw.to_string()
    }
}
