use vellum_core::{IndexedSearchQuery, SearchIndex, SearchQuery, search_pages};

fn indexed_ranges(
    index: &SearchIndex,
    query: &str,
    case_sensitive: bool,
) -> Vec<(u32, usize, usize)> {
    index
        .search(&IndexedSearchQuery {
            query: query.to_owned(),
            case_sensitive,
            whole_word: true,
            regex: false,
        })
        .into_iter()
        .map(|hit| (hit.page_index, hit.start_char, hit.char_len))
        .collect()
}

#[test]
fn indexes_all_sigma_forms_and_preserves_utf16_ranges() {
    let forms = [(0, "ΟΣ"), (1, "οσ"), (2, "ος")];
    let mut index = SearchIndex::new();
    for (page, word) in forms {
        index.set_page(page, format!("😀 {word}"));
    }

    for (page, word) in forms {
        assert_eq!(
            indexed_ranges(&index, word, false),
            [(0, 3, 2), (1, 3, 2), (2, 3, 2)],
            "{word}"
        );
        assert_eq!(indexed_ranges(&index, word, true), [(page, 3, 2)]);
    }
}

#[test]
fn keeps_original_ranges_in_joined_and_expanded_search_text() {
    let mut index = SearchIndex::new();
    index.set_page(0, "😀 Ο-\nΣ ο\u{2028}ς İΟΣ".to_owned());

    assert_eq!(indexed_ranges(&index, "ος", false), [(0, 3, 4), (0, 8, 3)]);
    assert_eq!(indexed_ranges(&index, "i\u{0307}ος", false), [(0, 12, 3)]);
    assert_eq!(indexed_ranges(&index, "İΟΣ", true), [(0, 12, 3)]);
}

#[test]
fn legacy_page_search_uses_the_same_fold_and_character_offsets() {
    let pages = ["😀 İΟΣ οσ ος"];
    let search = |term: &str, case_sensitive| {
        search_pages(
            &pages,
            &SearchQuery {
                query: term.to_owned(),
                case_sensitive,
            },
        )
        .into_iter()
        .map(|hit| (hit.start_char, hit.char_len))
        .collect::<Vec<_>>()
    };
    for term in ["ΟΣ", "οσ", "ος"] {
        assert_eq!(search(term, false), [(3, 2), (6, 2), (9, 2)]);
    }
    assert_eq!(search("ος", true), [(9, 2)]);
    assert_eq!(search("i\u{0307}ος", false), [(2, 3)]);
}

#[test]
fn keeps_existing_non_sigma_case_rules() {
    let mut index = SearchIndex::new();
    index.set_page(0, "Straße İ I ı".to_owned());
    assert_eq!(indexed_ranges(&index, "strasse", false), []);
    assert_eq!(indexed_ranges(&index, "i\u{0307}", false), [(0, 7, 1)]);
    assert_eq!(indexed_ranges(&index, "ı", false), [(0, 11, 1)]);

    index.set_page(0, "Ꭰ ꭰ".to_owned());
    assert_eq!(indexed_ranges(&index, "Ꭰ", false), [(0, 0, 1), (0, 2, 1)]);
    assert_eq!(indexed_ranges(&index, "ꭰ", false), [(0, 0, 1), (0, 2, 1)]);
}
