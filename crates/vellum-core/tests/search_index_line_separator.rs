use vellum_core::{IndexedSearchQuery, SearchIndex};

const NO_HITS: [(usize, usize); 0] = [];

fn whole_word_ranges(text: &str, phrase: &str) -> Vec<(usize, usize)> {
    let mut index = SearchIndex::new();
    index.set_page(0, text.to_string());
    index
        .search(&IndexedSearchQuery {
            query: phrase.to_string(),
            case_sensitive: false,
            whole_word: true,
            regex: false,
        })
        .into_iter()
        .map(|hit| (hit.start_char, hit.char_len))
        .collect()
}

#[test]
fn finds_phrases_across_line_separators_with_original_utf16_offsets() {
    assert_eq!(whole_word_ranges("a\u{2028}b", "a b"), [(0, 3)]);
    for separator in ["\n", "\r\n", "\u{2028}"] {
        let text = format!("😀 foo{separator}bar");
        assert_eq!(
            whole_word_ranges(&text, "foo bar"),
            [(3, 6 + separator.encode_utf16().count())]
        );
        assert_eq!(
            whole_word_ranges(&text, "bar"),
            [(6 + separator.encode_utf16().count(), 3)]
        );
    }
}

#[test]
fn applies_existing_hyphen_join_rules_at_a_unicode_line_separator() {
    for hyphen in ["-", "\u{00ad}"] {
        let text = format!("😀foo{hyphen}\u{2028}bar");
        assert_eq!(whole_word_ranges(&text, "foobar"), [(2, 8)]);
        assert_eq!(whole_word_ranges(&text, "foo"), NO_HITS);
        assert_eq!(whole_word_ranges(&text, "bar"), NO_HITS);
    }
}

#[test]
fn leaves_paragraph_boundaries_and_other_whitespace_distinct() {
    for separator in ["\u{2029}", "\u{0085}", "\t"] {
        let text = format!("foo{separator}bar");
        assert_eq!(whole_word_ranges(&text, "foo bar"), NO_HITS);
        assert_eq!(whole_word_ranges(&text, "foobar"), NO_HITS);
        assert_eq!(whole_word_ranges(&text, "foo"), [(0, 3)]);
        assert_eq!(whole_word_ranges(&text, "bar"), [(4, 3)]);
    }
    assert_eq!(whole_word_ranges("foo-\u{2029}bar", "foobar"), NO_HITS);
}
