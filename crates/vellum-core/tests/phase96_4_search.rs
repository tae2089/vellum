use vellum_core::{IndexedSearchQuery, SearchIndex, TextMatchRange};

fn query(text: &str, whole_word: bool, regex: bool) -> IndexedSearchQuery {
    IndexedSearchQuery {
        query: text.to_string(),
        case_sensitive: false,
        whole_word,
        regex,
    }
}

#[test]
fn matches_end_of_line_and_soft_hyphens_as_single_word() {
    let mut index = SearchIndex::new();
    let line =
        "con\u{0002}tract con\u{fffe}tract con\u{00ad}tract con-\ntract con-\r\ntract con-\rtract";
    index.set_page(0, line.to_string());

    for whole_word in [false, true] {
        let hits = index.search(&query("contract", whole_word, false));
        let ranges: Vec<_> = hits.iter().map(|h| (h.start_char, h.char_len)).collect();
        assert_eq!(
            ranges,
            vec![(0, 9), (10, 9), (20, 9), (30, 10), (41, 11), (53, 10)],
            "whole_word={whole_word}"
        );
    }

    let regex_hits = index.search(&query("contract", true, true));
    assert_eq!(regex_hits.len(), 6);
}

#[test]
fn does_not_collapse_inline_hyphen_or_hyphen_before_whitespace() {
    let mut index = SearchIndex::new();
    index.set_page(0, "well-known foo-\n bar".to_string());

    assert_eq!(
        index.search(&query("wellknown", false, false)),
        Vec::<TextMatchRange>::new()
    );
    assert_eq!(
        index.search(&query("foobar", false, false)),
        Vec::<TextMatchRange>::new()
    );
}

#[test]
fn matches_cross_line_phrases_with_whole_word_enabled() {
    let mut index = SearchIndex::new();
    index.set_page(
        0,
        "hello\r\nworld hello\nworld hello \r\nworld hello\r\n world xhello\r\nworld hello\r\nworldx con\u{0002}tract\r\nlaw".to_string(),
    );

    let hits = index.search(&query("hello world", true, false));
    assert_eq!(hits.len(), 4);
    let slices: Vec<&str> = hits
        .iter()
        .map(|h| {
            let text = "hello\r\nworld hello\nworld hello \r\nworld hello\r\n world xhello\r\nworld hello\r\nworldx con\u{0002}tract\r\nlaw";
            &text[h.start_char..h.start_char + h.char_len]
        })
        .collect();
    assert_eq!(
        slices,
        vec![
            "hello\r\nworld",
            "hello\nworld",
            "hello \r\nworld",
            "hello\r\n world",
        ]
    );

    let hyphen_phrase = index.search(&query("contract law", true, false));
    assert_eq!(hyphen_phrase.len(), 1);
}

#[test]
fn clear_resets_index_logically_with_isolation_and_reindexing() {
    let mut index_a = SearchIndex::new();
    let mut index_b = SearchIndex::new();
    index_a.set_page(0, "alpha token".to_string());
    index_b.set_page(0, "alpha token".to_string());

    assert_eq!(index_a.search(&query("alpha", true, false)).len(), 1);
    index_a.clear();
    index_a.clear();
    assert_eq!(index_a.page_count(), 0);
    assert_eq!(
        index_a.search(&query("alpha", true, false)),
        Vec::<TextMatchRange>::new()
    );

    // Independent viewer index remains intact.
    assert_eq!(index_b.page_count(), 1);
    assert_eq!(index_b.search(&query("alpha", true, false)).len(), 1);

    // Re-indexing after page edit reflects updated content.
    index_a.set_page(0, "beta updated".to_string());
    assert_eq!(
        index_a.search(&query("alpha", true, false)),
        Vec::<TextMatchRange>::new()
    );
    assert_eq!(index_a.search(&query("beta", true, false)).len(), 1);
}
