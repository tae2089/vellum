use std::collections::{BTreeSet, HashMap};

use serde::{Deserialize, Serialize};

use crate::mini_regex::MiniRegex;
use crate::search::{TextMatchRange, fold_literal_case};
use crate::search_collapse::{
    build_collapsed_view, build_spaced_view, contains_line_break, is_whole_word_boundary,
    make_range, search_literal_in_view, sort_and_dedup_page_hits,
};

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
    bigrams: HashMap<(char, char), BTreeSet<u32>>,
}

fn fold_case(text: &str) -> String {
    text.chars().flat_map(fold_literal_case).collect()
}

fn extract_bigrams(text: &str) -> BTreeSet<(char, char)> {
    let chars: Vec<char> = fold_case(text).chars().collect();
    let mut out = BTreeSet::new();
    for pair in chars.windows(2) {
        if pair[0].is_whitespace() || pair[1].is_whitespace() {
            continue;
        }
        out.insert((pair[0], pair[1]));
    }
    out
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
            let old_chars: Vec<char> = old.chars().collect();
            let (old_col, _) = build_collapsed_view(&old_chars);
            let old_col_s: String = old_col.into_iter().collect();
            for gram in extract_bigrams(&old)
                .into_iter()
                .chain(extract_bigrams(&old_col_s))
            {
                if let Some(set) = self.bigrams.get_mut(&gram) {
                    set.remove(&page_index);
                    if set.is_empty() {
                        self.bigrams.remove(&gram);
                    }
                }
            }
        }
        let chars: Vec<char> = text.chars().collect();
        let (col, _) = build_collapsed_view(&chars);
        let col_s: String = col.into_iter().collect();
        for gram in extract_bigrams(&text)
            .into_iter()
            .chain(extract_bigrams(&col_s))
        {
            self.bigrams.entry(gram).or_default().insert(page_index);
        }
        self.pages.insert(page_index, text);
    }

    fn candidate_pages(&self, query: &IndexedSearchQuery) -> Vec<u32> {
        if !query.regex {
            let grams = extract_bigrams(query.query.trim());
            if !grams.is_empty() {
                let mut postings: Vec<&BTreeSet<u32>> = Vec::with_capacity(grams.len());
                for gram in &grams {
                    let Some(set) = self.bigrams.get(gram) else {
                        return Vec::new();
                    };
                    postings.push(set);
                }
                postings.sort_unstable_by_key(|set| set.len());
                let mut iter = postings.into_iter();
                if let Some(smallest) = iter.next() {
                    let mut candidates: BTreeSet<u32> = smallest.clone();
                    for next in iter {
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
        self.try_search(query).unwrap_or_default()
    }

    pub fn try_search(&self, query: &IndexedSearchQuery) -> Result<Vec<TextMatchRange>, String> {
        let trimmed = query.query.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        let candidates = self.candidate_pages(query);
        if candidates.is_empty() {
            return Ok(Vec::new());
        }

        if query.regex {
            let re = MiniRegex::try_compile(trimmed, query.case_sensitive)?;
            let mut results = Vec::new();
            for page_index in candidates {
                let Some(text) = self.pages.get(&page_index) else {
                    continue;
                };
                let page_start = results.len();
                let chars: Vec<char> = text.chars().collect();
                let utf16 = build_utf16_offsets(&chars);
                for (start, len) in re.try_find_all(&chars)? {
                    if query.whole_word && !is_whole_word_boundary(&chars, start, len) {
                        continue;
                    }
                    results.push(make_range(page_index, &chars, &utf16, start, start + len));
                }
                let (col, map) = build_collapsed_view(&chars);
                if col.len() != chars.len() {
                    for (cs, clen) in re.try_find_all(&col)? {
                        let os = map[cs];
                        let oe = map[cs + clen - 1] + 1;
                        if contains_line_break(&chars, os, oe)
                            && (!query.whole_word || is_whole_word_boundary(&chars, os, oe - os))
                        {
                            results.push(make_range(page_index, &chars, &utf16, os, oe));
                        }
                    }
                    sort_and_dedup_page_hits(&mut results, page_start);
                }
            }
            return Ok(results);
        }

        let needle: Vec<char> = if query.case_sensitive {
            trimmed.chars().collect()
        } else {
            fold_case(trimmed).chars().collect()
        };
        let mut results = Vec::new();
        for page_index in candidates {
            let Some(text) = self.pages.get(&page_index) else {
                continue;
            };
            let page_start = results.len();
            let orig: Vec<char> = text.chars().collect();
            let utf16 = build_utf16_offsets(&orig);
            search_literal_in_view(
                page_index,
                &orig,
                &orig,
                &(0..orig.len()).collect::<Vec<_>>(),
                &utf16,
                &needle,
                query,
                false,
                &mut results,
            );
            let (col, map) = build_collapsed_view(&orig);
            if col.len() != orig.len() {
                search_literal_in_view(
                    page_index,
                    &orig,
                    &col,
                    &map,
                    &utf16,
                    &needle,
                    query,
                    true,
                    &mut results,
                );
            }
            let (spaced, spaced_map) = build_spaced_view(&orig);
            if spaced != orig {
                search_literal_in_view(
                    page_index,
                    &orig,
                    &spaced,
                    &spaced_map,
                    &utf16,
                    &needle,
                    query,
                    true,
                    &mut results,
                );
            }
            sort_and_dedup_page_hits(&mut results, page_start);
        }
        Ok(results)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn orders_wrapped_and_single_line_hits_by_page_and_utf16_start() {
        let mut index = SearchIndex::new();
        index.set_page(8, "cooperate coop\nerate".to_string());
        index.set_page(2, "😀 coop\nerate cooperate".to_string());

        for (regex, whole_word) in [(false, false), (false, true), (true, false), (true, true)] {
            let query = IndexedSearchQuery {
                query: if regex { "co[o]perate" } else { "cooperate" }.to_string(),
                case_sensitive: false,
                whole_word,
                regex,
            };
            let hits = index.try_search(&query).expect("valid query");
            let ranges: Vec<_> = hits
                .iter()
                .map(|hit| (hit.page_index, hit.start_char, hit.char_len))
                .collect();
            assert_eq!(
                ranges,
                [(2, 3, 10), (2, 14, 9), (8, 0, 9), (8, 10, 10)],
                "{query:?}"
            );
        }
    }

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

    #[test]
    fn intersects_smallest_posting_list_with_copy_bigrams() {
        let mut index = SearchIndex::new();
        for p in 0..200_u32 {
            index.set_page(p, "ab ab ab common header".to_string());
        }
        index.set_page(142, "ab common header zqrare".to_string());

        let q = IndexedSearchQuery {
            query: "ab common header zqrare".to_string(),
            case_sensitive: false,
            whole_word: false,
            regex: false,
        };
        assert_eq!(index.candidate_pages(&q), vec![142]);
        let hits = index.search(&q);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].page_index, 142);
    }
}
