// Keep token handling and limits aligned with packages/core/src/compliance-tags.ts.
const MAX_DICTIONARY_BYTES: usize = 1_048_576;
const MAX_DEPTH: usize = 64;

#[derive(Clone, Copy, Default)]
pub(super) struct Tags {
    pub(super) is_marked: bool,
    pub(super) figure_count: usize,
    pub(super) figure_missing_alt_count: usize,
}

#[derive(Default)]
struct Dictionary<'a> {
    pending_key: Option<&'a [u8]>,
    mark_info: bool,
    figure: bool,
    alt: bool,
}

enum Frame<'a> {
    Dictionary(Dictionary<'a>),
    Array,
}

fn whitespace(byte: u8) -> bool {
    matches!(byte, 0 | 9 | 10 | 12 | 13 | 32)
}

fn delimiter(byte: u8) -> bool {
    whitespace(byte) || b"()<>[]/%".contains(&byte)
}

/// One forward cursor, with a hard read boundary even inside a single token.
struct Tokens<'a> {
    bytes: &'a [u8],
    pos: usize,
    end: usize,
    #[cfg(test)]
    reads: usize,
}

impl<'a> Tokens<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self {
            bytes,
            pos: 0,
            end: bytes.len(),
            #[cfg(test)]
            reads: 0,
        }
    }

    fn peek(&mut self) -> Option<u8> {
        if self.pos == self.end {
            return None;
        }
        #[cfg(test)]
        {
            self.reads += 1;
        }
        Some(self.bytes[self.pos])
    }

    fn take(&mut self) -> Option<u8> {
        let byte = self.peek()?;
        self.pos += 1;
        Some(byte)
    }

    fn skip_literal(&mut self) {
        let mut depth = 1_usize;
        while let Some(b) = self.take() {
            match b {
                b'\\' => {
                    self.take();
                }
                b'(' => depth += 1,
                b')' if depth == 1 => break,
                b')' => depth -= 1,
                _ => {}
            }
        }
    }

    fn token(&mut self) -> Option<&'a [u8]> {
        while let Some(byte) = self.take() {
            let start = self.pos - 1;
            match byte {
                b if whitespace(b) => continue,
                b'%' => {
                    while self.take().is_some_and(|b| !matches!(b, b'\n' | b'\r')) {}
                    continue;
                }
                b'(' => self.skip_literal(),
                b'<' | b'>' if self.peek() == Some(byte) => self.pos += 1,
                // This also skips inline XML tags outside PDF dictionaries.
                b'<' => while self.take().is_some_and(|b| b != b'>') {},
                b'/' => self.skip_word(),
                b if !delimiter(b) => self.skip_word(),
                _ => {}
            }
            return Some(&self.bytes[start..self.pos]);
        }
        None
    }

    fn skip_word(&mut self) {
        while self.peek().is_some_and(|b| !delimiter(b)) {
            self.pos += 1;
        }
    }
}

fn scan_tokens(tokens: &mut Tokens<'_>) -> Option<Tags> {
    let mut stack = Vec::new();
    let mut tags = Tags::default();
    while let Some(token) = tokens.token() {
        // Arrays outside any dictionary do not count towards its depth.
        if stack.is_empty() {
            if token != b"<<" {
                continue;
            }
            let start = tokens.pos - 2;
            tokens.end = tokens
                .bytes
                .len()
                .min(start.saturating_add(MAX_DICTIONARY_BYTES));
        }
        let key = match stack.last_mut() {
            Some(Frame::Dictionary(dict)) => {
                let key = dict.pending_key.take();
                dict.alt |= key == Some(b"/Alt") && !matches!(token, b">>" | b"()" | b"<>");
                key
            }
            _ => None,
        };
        match token {
            b"<<" | b"[" => {
                if stack.len() >= MAX_DEPTH {
                    return None;
                }
                stack.push(if token == b"[" {
                    Frame::Array
                } else {
                    Frame::Dictionary(Dictionary {
                        mark_info: key == Some(b"/MarkInfo"),
                        ..Dictionary::default()
                    })
                });
            }
            b">>" if matches!(stack.last(), Some(Frame::Dictionary(_))) => {
                if let Some(Frame::Dictionary(dict)) = stack.pop()
                    && dict.figure
                {
                    tags.figure_count += 1;
                    tags.figure_missing_alt_count += usize::from(!dict.alt);
                }
                if stack.is_empty() {
                    tokens.end = tokens.bytes.len();
                }
            }
            b"]" if matches!(stack.last(), Some(Frame::Array)) => {
                stack.pop();
            }
            _ => {
                if let Some(Frame::Dictionary(dict)) = stack.last_mut() {
                    match key {
                        Some(b"/S") if token == b"/Figure" => dict.figure = true,
                        Some(b"/Marked") if dict.mark_info && token == b"true" => {
                            tags.is_marked = true;
                        }
                        None if token.starts_with(b"/") => {
                            dict.pending_key = Some(token);
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    // If the bounded cursor stopped before EOF, discard all partial results.
    (tokens.pos == tokens.bytes.len()).then_some(tags)
}

pub(super) fn scan(bytes: &[u8]) -> Option<Tags> {
    scan_tokens(&mut Tokens::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::{Tokens, scan_tokens};

    #[test]
    fn compliance_tag_reads_scale_with_ordinary_struct_elements() {
        fn reads(count: usize) -> usize {
            let item = "<< /S /Figure /Alt (Map) /Pg 9 0 R >> ";
            let document = format!("<< /K [ {}] >>", item.repeat(count));
            let mut tokens = Tokens::new(document.as_bytes());
            let tags = scan_tokens(&mut tokens).expect("ordinary structure tree");
            assert_eq!(
                (tags.figure_count, tags.figure_missing_alt_count),
                (count, 0)
            );
            assert!(tokens.reads <= document.len() * 2);
            tokens.reads
        }
        let small = reads(128);
        let large = reads(256);
        assert!((small * 19 / 10..=small * 2).contains(&large));
    }
}
