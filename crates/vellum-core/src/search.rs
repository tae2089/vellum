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

fn find_page_matches(
    page_index: u32,
    page_text: &str,
    needle_chars: &[char],
    case_sensitive: bool,
) -> Vec<TextMatchRange> {
    let original_chars: Vec<char> = page_text.chars().collect();
    let haystack: Vec<char> = if case_sensitive {
        original_chars.clone()
    } else {
        original_chars
            .iter()
            .flat_map(|ch| ch.to_lowercase())
            .collect()
    };

    if needle_chars.is_empty() || haystack.len() < needle_chars.len() {
        return Vec::new();
    }

    let mut matches = Vec::new();
    let mut cursor = 0;
    while cursor + needle_chars.len() <= haystack.len() {
        if haystack[cursor..cursor + needle_chars.len()] == *needle_chars {
            let safe_start = cursor.min(original_chars.len());
            let snippet = extract_snippet(&original_chars, safe_start, needle_chars.len());
            matches.push(TextMatchRange {
                page_index,
                start_char: safe_start,
                char_len: needle_chars.len(),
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
        trimmed.chars().flat_map(char::to_lowercase).collect()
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
}
