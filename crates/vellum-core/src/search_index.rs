use std::collections::{BTreeSet, HashMap};

use serde::{Deserialize, Serialize};

use crate::mini_regex::MiniRegex;
use crate::search::TextMatchRange;

const SNIPPET_PADDING_CHARS: usize = 20;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexedSearchQuery {
    pub query: String,
    #[serde(default)]
    pub case_sensitive: bool,
    #[serde(default)]
    pub whole_word: bool,
    #[serde(default)]
    pub regex: bool,
}

#[derive(Debug, Default)]
pub struct SearchIndex {
    pages: HashMap<u32, String>,
    bigrams: HashMap<String, BTreeSet<u32>>,
}

fn fold_lower(text: &str) -> String {
    text.chars().flat_map(char::to_lowercase).collect()
}

fn extract_bigrams(text: &str) -> BTreeSet<String> {
    let chars: Vec<char> = fold_lower(text).chars().collect();
    let mut out = BTreeSet::new();
    for pair in chars.windows(2) {
        if pair[0].is_whitespace() || pair[1].is_whitespace() {
            continue;
        }
        let mut gram = String::with_capacity(8);
        gram.push(pair[0]);
        gram.push(pair[1]);
        out.insert(gram);
    }
    out
}

fn is_word_char(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_'
}

fn is_whole_word_boundary(chars: &[char], start: usize, len: usize) -> bool {
    let left_ok = start == 0 || !is_word_char(chars[start - 1]);
    let end = start + len;
    let right_ok = end >= chars.len() || !is_word_char(chars[end]);
    left_ok && right_ok
}

fn extract_snippet(chars: &[char], start: usize, len: usize) -> String {
    let from = start.saturating_sub(SNIPPET_PADDING_CHARS);
    let to = (start + len + SNIPPET_PADDING_CHARS).min(chars.len());
    chars[from..to].iter().collect()
}

fn build_utf16_offsets(chars: &[char]) -> Vec<usize> {
    let mut offsets = Vec::with_capacity(chars.len() + 1);
    let mut acc = 0usize;
    offsets.push(0);
    for ch in chars {
        acc += ch.len_utf16();
        offsets.push(acc);
    }
    offsets
}

impl SearchIndex {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn clear(&mut self) {
        self.pages.clear();
        self.bigrams.clear();
    }

    pub fn page_count(&self) -> usize {
        self.pages.len()
    }

    pub fn set_page(&mut self, page_index: u32, text: String) {
        if let Some(old) = self.pages.remove(&page_index) {
            for gram in extract_bigrams(&old) {
                if let Some(set) = self.bigrams.get_mut(&gram) {
                    set.remove(&page_index);
                    if set.is_empty() {
                        self.bigrams.remove(&gram);
                    }
                }
            }
        }
        for gram in extract_bigrams(&text) {
            self.bigrams.entry(gram).or_default().insert(page_index);
        }
        self.pages.insert(page_index, text);
    }

    fn candidate_pages(&self, query: &IndexedSearchQuery) -> Vec<u32> {
        if !query.regex {
            let grams = extract_bigrams(query.query.trim());
            if !grams.is_empty() {
                let mut iter = grams.iter();
                if let Some(first) = iter.next() {
                    let Some(initial) = self.bigrams.get(first) else {
                        return Vec::new();
                    };
                    let mut candidates: BTreeSet<u32> = initial.clone();
                    for gram in iter {
                        let Some(next) = self.bigrams.get(gram) else {
                            return Vec::new();
                        };
                        candidates.retain(|p| next.contains(p));
                        if candidates.is_empty() {
                            return Vec::new();
                        }
                    }
                    return candidates.into_iter().collect();
                }
            }
        }
        let mut all: Vec<u32> = self.pages.keys().copied().collect();
        all.sort_unstable();
        all
    }

    pub fn search(&self, query: &IndexedSearchQuery) -> Vec<TextMatchRange> {
        let trimmed = query.query.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }
        let candidates = self.candidate_pages(query);
        if candidates.is_empty() {
            return Vec::new();
        }

        if query.regex {
            let Some(re) = MiniRegex::compile(trimmed, query.case_sensitive) else {
                return Vec::new();
            };
            let mut results = Vec::new();
            for page_index in candidates {
                let Some(text) = self.pages.get(&page_index) else {
                    continue;
                };
                let chars: Vec<char> = text.chars().collect();
                let utf16 = build_utf16_offsets(&chars);
                for (start, len) in re.find_all(&chars) {
                    if query.whole_word && !is_whole_word_boundary(&chars, start, len) {
                        continue;
                    }
                    let u_start = utf16[start];
                    let u_end = utf16[start + len];
                    results.push(TextMatchRange {
                        page_index,
                        start_char: u_start,
                        char_len: u_end - u_start,
                        snippet: extract_snippet(&chars, start, len),
                    });
                }
            }
            return results;
        }

        let needle: Vec<char> = if query.case_sensitive {
            trimmed.chars().collect()
        } else {
            fold_lower(trimmed).chars().collect()
        };
        let mut results = Vec::new();
        for page_index in candidates {
            let Some(text) = self.pages.get(&page_index) else {
                continue;
            };
            let orig: Vec<char> = text.chars().collect();
            let utf16 = build_utf16_offsets(&orig);
            let (hay, hay_to_orig): (Vec<char>, Vec<usize>) = if query.case_sensitive {
                (orig.clone(), (0..orig.len()).collect())
            } else {
                let mut folded = Vec::with_capacity(orig.len());
                let mut map = Vec::with_capacity(orig.len());
                for (orig_idx, ch) in orig.iter().enumerate() {
                    for lower in ch.to_lowercase() {
                        folded.push(lower);
                        map.push(orig_idx);
                    }
                }
                (folded, map)
            };
            let mut cursor = 0;
            while cursor + needle.len() <= hay.len() {
                if hay[cursor..cursor + needle.len()] == needle[..] {
                    let orig_start = hay_to_orig[cursor];
                    let orig_end = hay_to_orig[cursor + needle.len() - 1] + 1;
                    let orig_len = orig_end - orig_start;
                    if !query.whole_word || is_whole_word_boundary(&orig, orig_start, orig_len) {
                        let u_start = utf16[orig_start];
                        let u_end = utf16[orig_end];
                        results.push(TextMatchRange {
                            page_index,
                            start_char: u_start,
                            char_len: u_end - u_start,
                            snippet: extract_snippet(&orig, orig_start, orig_len),
                        });
                    }
                    cursor += needle.len();
                } else {
                    cursor += 1;
                }
            }
        }
        results
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_utf16_offsets_after_emoji_and_ext_b_kanji() {
        let mut index = SearchIndex::new();
        let line = format!("{}𠮷 hello SECRET", "😀".repeat(8));
        index.set_page(0, line.clone());
        let expected_utf16 = line.find("SECRET").expect("SECRET present");
        let expected_start = line[..expected_utf16].encode_utf16().count();

        let whole = index.search(&IndexedSearchQuery {
            query: "SECRET".to_string(),
            case_sensitive: true,
            whole_word: true,
            regex: false,
        });
        assert_eq!(whole.len(), 1);
        assert_eq!(whole[0].start_char, expected_start);
        assert_eq!(whole[0].char_len, 6);

        let re_hits = index.search(&IndexedSearchQuery {
            query: "SEC[A-Z]+".to_string(),
            case_sensitive: true,
            whole_word: false,
            regex: true,
        });
        assert_eq!(re_hits.len(), 1);
        assert_eq!(re_hits[0].start_char, expected_start);
        assert_eq!(re_hits[0].char_len, 6);
    }

    #[test]
    fn indexes_and_filters_candidates_across_120_pages() {
        let mut index = SearchIndex::new();
        for i in 0..120_u32 {
            index.set_page(i, format!("문서 {i} 페이지 일반 본문 vellum"));
        }
        index.set_page(99, "특수 키워드 암호화PDF검증 토큰-42".to_string());

        let hits = index.search(&IndexedSearchQuery {
            query: "암호화pdf검증".to_string(),
            case_sensitive: false,
            whole_word: false,
            regex: false,
        });
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].page_index, 99);
        assert!(hits[0].snippet.contains("암호화PDF검증"));

        // Overwrite page 99 -> old term must no longer match
        index.set_page(99, "갱신된 본문 내용".to_string());
        let after = index.search(&IndexedSearchQuery {
            query: "암호화PDF검증".to_string(),
            case_sensitive: false,
            whole_word: false,
            regex: false,
        });
        assert_eq!(after, Vec::<TextMatchRange>::new());
    }

    #[test]
    fn supports_whole_word_and_regex_queries() {
        let mut index = SearchIndex::new();
        index.set_page(0, "cat catalog scatter 2026-12-24 ID-42".to_string());
        index.set_page(1, "한글 전화번호 010-1234-5678 및 dog".to_string());

        let whole = index.search(&IndexedSearchQuery {
            query: "cat".to_string(),
            case_sensitive: false,
            whole_word: true,
            regex: false,
        });
        assert_eq!(whole.len(), 1);
        assert_eq!(whole[0].start_char, 0);

        let date_hits = index.search(&IndexedSearchQuery {
            query: r"\d\d\d\d-\d\d-\d\d".to_string(),
            case_sensitive: false,
            whole_word: false,
            regex: true,
        });
        assert_eq!(date_hits.len(), 1);
        assert_eq!(date_hits[0].page_index, 0);

        let alt_hits = index.search(&IndexedSearchQuery {
            query: "ID-[0-9]+|dog".to_string(),
            case_sensitive: true,
            whole_word: false,
            regex: true,
        });
        assert_eq!(alt_hits.len(), 2);
        assert_eq!(alt_hits[0].page_index, 0);
        assert_eq!(alt_hits[1].page_index, 1);
    }

    #[test]
    fn maps_unicode_case_folding_offsets_in_whole_word_index_search() {
        let mut index = SearchIndex::new();
        let prefix = format!("{} secret ", "İ".repeat(12));
        let text = format!("{prefix}target");
        let expected_start = prefix.chars().count();
        index.set_page(0, text);

        let hits = index.search(&IndexedSearchQuery {
            query: "target".to_string(),
            case_sensitive: false,
            whole_word: true,
            regex: false,
        });
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].start_char, expected_start);
        assert_eq!(hits[0].char_len, 6);
    }
}
