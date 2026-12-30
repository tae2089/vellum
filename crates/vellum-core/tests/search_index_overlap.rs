use vellum_core::{IndexedSearchQuery, SearchIndex};

fn whole_word_ranges(text: &str, phrase: &str, case_sensitive: bool) -> Vec<(usize, usize)> {
    let mut index = SearchIndex::new();
    index.set_page(0, text.to_string());
    index
        .search(&IndexedSearchQuery {
            query: phrase.to_string(),
            case_sensitive,
            whole_word: true,
            regex: false,
        })
        .into_iter()
        .map(|hit| (hit.start_char, hit.char_len))
        .collect()
}

#[test]
fn finds_an_overlapping_phrase_after_a_rejected_whole_word_candidate() {
    for case_sensitive in [false, true] {
        assert_eq!(
            whole_word_ranges("xfoo foo foo", "foo foo", case_sensitive),
            [(5, 7)]
        );
        assert_eq!(
            whole_word_ranges("foo foo fo", "foo fo", case_sensitive),
            [(4, 6)]
        );
    }
}

#[test]
fn preserves_utf16_offsets_after_a_rejected_case_folded_candidate() {
    assert_eq!(whole_word_ranges("😀xİ İ İ", "İ İ", false), [(5, 3)]);
}

#[test]
fn keeps_accepted_phrases_non_overlapping_and_ordered() {
    assert_eq!(
        whole_word_ranges("xfoo foo foo foo foo", "foo foo", false),
        [(5, 7), (13, 7)]
    );
}

#[test]
fn finds_an_overlapping_whole_word_candidate_in_the_spaced_view() {
    assert_eq!(
        whole_word_ranges("xfoo\nfoo\nfoo", "foo foo", false),
        [(5, 7)]
    );
}

#[test]
fn deduplicates_the_same_range_from_collapsed_and_spaced_views() {
    assert_eq!(whole_word_ranges("foo-\nbar", "foobar", false), [(0, 8)]);
}
