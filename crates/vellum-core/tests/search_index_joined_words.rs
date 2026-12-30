use vellum_core::{IndexedSearchQuery, SearchIndex};

const NO_HITS: [(usize, usize); 0] = [];

fn ranges(index: &SearchIndex, query: &str, whole_word: bool, regex: bool) -> Vec<(usize, usize)> {
    index
        .search(&IndexedSearchQuery {
            query: query.to_owned(),
            case_sensitive: false,
            whole_word,
            regex,
        })
        .into_iter()
        .map(|hit| (hit.start_char, hit.char_len))
        .collect()
}

#[test]
fn rejects_prefix_and_suffix_of_a_joined_word_in_whole_word_search() {
    let mut index = SearchIndex::new();
    for join in [
        "\u{00ad}",
        "\u{0002}",
        "\u{fffe}",
        "\u{00ad}\u{00ad}",
        "\u{00ad}\r\n",
        "-\r\n",
    ] {
        index.set_page(0, format!("😀 co{join}operate"));
        let join_units = join.encode_utf16().count();
        for regex in [false, true] {
            assert_eq!(ranges(&index, "co", true, regex), NO_HITS, "{join:?}");
            assert_eq!(ranges(&index, "operate", true, regex), NO_HITS, "{join:?}");
            assert_eq!(
                ranges(&index, "cooperate", true, regex),
                [(3, 9 + join_units)],
                "{join:?}"
            );
        }
        assert_eq!(ranges(&index, "co", false, false), [(3, 2)]);
        assert_eq!(
            ranges(&index, "operate", false, false),
            [(5 + join_units, 7)]
        );
    }
}

#[test]
fn rejects_partial_hits_spanning_another_join_in_the_same_word() {
    let mut index = SearchIndex::new();
    index.set_page(0, "co\u{00ad}oper\u{00ad}ate".to_owned());
    assert_eq!(ranges(&index, "operate", true, false), NO_HITS);
    assert_eq!(ranges(&index, "cooperate", true, false), [(0, 11)]);
    index.set_page(0, "c\u{00ad}o\u{00ad}operate".to_owned());
    assert_eq!(ranges(&index, "co", true, false), NO_HITS);
    assert_eq!(ranges(&index, "cooperate", true, false), [(0, 11)]);
}

#[test]
fn preserves_independent_words_at_real_separators() {
    let mut index = SearchIndex::new();
    for separator in [" ", "-", "\r\n", "\u{00ad} ", " \u{00ad}"] {
        index.set_page(0, format!("co{separator}operate"));
        let second_start = 2 + separator.encode_utf16().count();
        assert_eq!(ranges(&index, "co", true, false), [(0, 2)]);
        assert_eq!(ranges(&index, "operate", true, false), [(second_start, 7)]);
    }
}
