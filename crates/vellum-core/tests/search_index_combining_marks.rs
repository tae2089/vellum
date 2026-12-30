use vellum_core::{IndexedSearchQuery, SearchIndex};

fn whole_word(text: &str) -> IndexedSearchQuery {
    IndexedSearchQuery {
        query: text.to_owned(),
        case_sensitive: false,
        whole_word: true,
        regex: false,
    }
}

#[test]
fn whole_word_matches_keep_combining_marks_and_original_utf16_offsets() {
    // Representative Mn, supplementary Mc, class-zero Mc, and class-zero Me.
    for mark in ['\u{0301}', '\u{1d165}', '\u{0f3e}', '\u{20dd}'] {
        let mut index = SearchIndex::new();
        index.set_page(0, format!("😀 (cafe{mark})"));
        index.set_page(1, format!("😀 (foo\r\nbar{mark})"));
        index.set_page(2, "😀 cafe.".to_owned());

        let plain = index.try_search(&whole_word("cafe")).expect("plain query");
        assert_eq!(plain.len(), 1, "partial match before {mark:?}");
        assert_eq!(
            plain[0].page_index, 2,
            "punctuation remains a word boundary"
        );
        assert!(
            index
                .try_search(&whole_word("foo bar"))
                .expect("cross-line query")
                .is_empty(),
            "partial cross-line match before {mark:?}",
        );

        for (page, text, len) in [(0, "cafe", 4), (1, "foo bar", 8)] {
            let query = whole_word(&format!("{text}{mark}"));
            let ranges = index.try_search(&query).expect("complete query");
            assert_eq!(ranges.len(), 1);
            assert_eq!(
                (
                    ranges[0].page_index,
                    ranges[0].start_char,
                    ranges[0].char_len
                ),
                (page, 4, len + mark.len_utf16()),
            );
        }
    }
}
