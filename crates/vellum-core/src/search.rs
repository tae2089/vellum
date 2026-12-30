use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchQuery {
    pub query: String,
    #[serde(default)]
    pub case_sensitive: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextMatchRange {
    pub page_index: u32,
    pub start_char: usize,
    pub char_len: usize,
    pub snippet: String,
}

const SNIPPET_PADDING_CHARS: usize = 20;

fn extract_snippet(chars: &[char], start: usize, len: usize) -> String {
    let from = start.saturating_sub(SNIPPET_PADDING_CHARS);
    let to = (start + len + SNIPPET_PADDING_CHARS).min(chars.len());
    chars[from..to].iter().collect()
}

/// Keeps lowercase expansions while applying Unicode simple folds to the resulting scalars.
pub(crate) fn fold_literal_case(ch: char) -> impl Iterator<Item = char> {
    ch.to_lowercase().map(|lower| {
        unicode_case_mapping::case_folded(lower)
            .and_then(|mapped| char::from_u32(mapped.get()))
            .unwrap_or(lower)
    })
}

fn build_folded_with_map(original_chars: &[char]) -> (Vec<char>, Vec<usize>) {
    let mut folded = Vec::with_capacity(original_chars.len());
    let mut map = Vec::with_capacity(original_chars.len());
    for (orig_idx, ch) in original_chars.iter().enumerate() {
        for mapped in fold_literal_case(*ch) {
            folded.push(mapped);
            map.push(orig_idx);
        }
    }
    (folded, map)
}

fn find_page_matches(
    page_index: u32,
    page_text: &str,
    needle_chars: &[char],
    case_sensitive: bool,
) -> Vec<TextMatchRange> {
    let original_chars: Vec<char> = page_text.chars().collect();
    let (haystack, hay_to_orig) = if case_sensitive {
        (original_chars.clone(), (0..original_chars.len()).collect())
    } else {
        build_folded_with_map(&original_chars)
    };

    if needle_chars.is_empty() || haystack.len() < needle_chars.len() {
        return Vec::new();
    }

    let mut matches = Vec::new();
    let mut cursor = 0;
    while cursor + needle_chars.len() <= haystack.len() {
        if haystack[cursor..cursor + needle_chars.len()] == *needle_chars {
            let orig_start = hay_to_orig[cursor];
            let orig_end = hay_to_orig[cursor + needle_chars.len() - 1] + 1;
            let orig_len = orig_end - orig_start;
            let snippet = extract_snippet(&original_chars, orig_start, orig_len);
            matches.push(TextMatchRange {
                page_index,
                start_char: orig_start,
                char_len: orig_len,
                snippet,
            });
            cursor += needle_chars.len();
        } else {
            cursor += 1;
        }
    }
    matches
}

/// Searches Unicode text across pages (Korean/CJK safe) and returns char-indexed matches.
pub fn search_pages(pages: &[&str], search: &SearchQuery) -> Vec<TextMatchRange> {
    let trimmed = search.query.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }

    let needle_chars: Vec<char> = if search.case_sensitive {
        trimmed.chars().collect()
    } else {
        trimmed.chars().flat_map(fold_literal_case).collect()
    };

    let mut results = Vec::new();
    for (idx, page_text) in pages.iter().enumerate() {
        let Ok(page_index) = u32::try_from(idx) else {
            break;
        };
        results.extend(find_page_matches(
            page_index,
            page_text,
            &needle_chars,
            search.case_sensitive,
        ));
    }
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_korean_and_english_matches_across_pages() {
        let pages = [
            "Vellum 한글 PDF 렌더링 테스트 — 1페이지",
            "2페이지 — Vellum 검색 테스트 vellum",
        ];

        let ko_matches = search_pages(
            &pages,
            &SearchQuery {
                query: "페이지".to_string(),
                case_sensitive: false,
            },
        );
        assert_eq!(ko_matches.len(), 2);
        assert_eq!(ko_matches[0].page_index, 0);
        assert_eq!(ko_matches[1].page_index, 1);
        assert!(ko_matches[0].snippet.contains("1페이지"));

        let insensitive_matches = search_pages(
            &pages,
            &SearchQuery {
                query: "vellum".to_string(),
                case_sensitive: false,
            },
        );
        assert_eq!(insensitive_matches.len(), 3);

        let exact_matches = search_pages(
            &pages,
            &SearchQuery {
                query: "Vellum".to_string(),
                case_sensitive: true,
            },
        );
        assert_eq!(exact_matches.len(), 2);
    }

    #[test]
    fn returns_empty_for_blank_query() {
        let pages = ["hello 한글"];
        let matches = search_pages(
            &pages,
            &SearchQuery {
                query: "   ".to_string(),
                case_sensitive: false,
            },
        );
        assert_eq!(matches, Vec::<TextMatchRange>::new());
    }

    #[test]
    fn maps_unicode_case_folding_offsets_back_to_original_chars() {
        let prefix = format!("{} secret ", "İ".repeat(12));
        let text = format!("{prefix}target");
        let expected_start = prefix.chars().count();
        let pages = [text.as_str()];
        let matches = search_pages(
            &pages,
            &SearchQuery {
                query: "target".to_string(),
                case_sensitive: false,
            },
        );
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].start_char, expected_start);
        assert_eq!(matches[0].char_len, 6);
    }
}
