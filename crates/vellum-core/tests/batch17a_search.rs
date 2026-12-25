use vellum_core::search_index::{IndexedSearchQuery, SearchIndex};

fn re_query(pattern: &str) -> IndexedSearchQuery {
    IndexedSearchQuery {
        query: pattern.to_string(),
        case_sensitive: false,
        whole_word: false,
        regex: true,
    }
}

#[test]
fn supports_common_regex_syntax_and_rejects_invalid_patterns_504() {
    let mut index = SearchIndex::new();
    index.set_page(
        0,
        "id 900101-1234567 tel 010-1234-5678 cat bcatb foo\nline2 end".to_string(),
    );

    let rrn = index.try_search(&re_query(r"\d{6}-\d{7}")).expect("rrn");
    assert_eq!(rrn.len(), 1);

    let grp = index.try_search(&re_query(r"(cat|foo)")).expect("group");
    assert_eq!(grp.len(), 3); // cat, bcatb, foo

    let wb = index
        .try_search(&re_query(r"\bcat\b"))
        .expect("word boundary");
    assert_eq!(wb.len(), 1);
    assert_eq!(wb[0].char_len, 3);

    let cls = index
        .try_search(&re_query(r"[\d-]+"))
        .expect("class escape");
    assert!(cls.iter().any(|m| m.char_len == 14)); // 900101-1234567

    let non_space = index.try_search(&re_query(r"\S+")).expect("non-space");
    assert!(non_space.len() >= 8);

    let ml = index.try_search(&re_query(r"^line2")).expect("multiline ^");
    assert_eq!(ml.len(), 1);
    assert_eq!(ml[0].char_len, 5);

    // Unsupported/invalid syntax must return Err instead of silently matching literals.
    assert!(index.try_search(&re_query(r"(?=foo)foo")).is_err());
    assert!(index.try_search(&re_query(r"(foo")).is_err());
    assert!(index.try_search(&re_query(r"[abc")).is_err());
    assert!(index.try_search(&re_query(r"\1")).is_err());
    assert!(index.try_search(&re_query(r"a{3,1}")).is_err());
}

#[test]
fn matches_cross_line_and_hyphenated_words_505() {
    let mut index = SearchIndex::new();
    index.set_page(
        0,
        "HONGGIL\r\nDONG and HONGGILDONG 계약\r\n서 inter-\nnational".to_string(),
    );

    let name_hits = index.search(&IndexedSearchQuery {
        query: "HONGGILDONG".to_string(),
        case_sensitive: true,
        whole_word: false,
        regex: false,
    });
    assert_eq!(name_hits.len(), 2);

    let ko_hits = index.search(&IndexedSearchQuery {
        query: "계약서".to_string(),
        case_sensitive: true,
        whole_word: false,
        regex: false,
    });
    assert_eq!(ko_hits.len(), 1);
    assert!(ko_hits[0].char_len >= 5);

    let hy_hits = index.search(&IndexedSearchQuery {
        query: "international".to_string(),
        case_sensitive: false,
        whole_word: false,
        regex: false,
    });
    assert_eq!(hy_hits.len(), 1);
    assert!(hy_hits[0].char_len >= 15);
}
