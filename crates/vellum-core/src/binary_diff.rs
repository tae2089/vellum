//! High-resolution RGBA pixel diff heatmap & linear-space Hirschberg LCS text diff.

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const MAX_DIFF_PIXELS: usize = 32_000_000;
pub const MAX_DIFF_TOKENS: usize = 20_000;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum BinaryDiffError {
    #[error("pixel dimensions overflow or exceed limit ({0})")]
    PixelLimitExceeded(usize),
    #[error("buffer length mismatch: expected {expected}, got {actual}")]
    BufferLengthMismatch { expected: usize, actual: usize },
    #[error("text diff token count exceeds limit ({0})")]
    TokenLimitExceeded(usize),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualDiffSummary {
    pub width: u32,
    pub height: u32,
    pub changed_pixels: usize,
    pub total_pixels: usize,
    pub change_ratio: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BinaryVisualDiff {
    pub summary: VisualDiffSummary,
    pub heatmap: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DiffOpKind {
    Equal,
    Insert,
    Delete,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextDiffOp {
    pub kind: DiffOpKind,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextDiffReport {
    pub ops: Vec<TextDiffOp>,
    pub added_count: usize,
    pub removed_count: usize,
    pub unchanged_count: usize,
    pub change_ratio: f64,
}

/// Computes per-pixel RGBA difference and produces a heatmap buffer matching `@vellum-sdk/core`.
pub fn diff_rgba_buffers(
    before: &[u8],
    after: &[u8],
    width: u32,
    height: u32,
    threshold: u8,
) -> Result<BinaryVisualDiff, BinaryDiffError> {
    let total_pixels = (width as usize)
        .checked_mul(height as usize)
        .ok_or(BinaryDiffError::PixelLimitExceeded(MAX_DIFF_PIXELS))?;
    if total_pixels > MAX_DIFF_PIXELS {
        return Err(BinaryDiffError::PixelLimitExceeded(MAX_DIFF_PIXELS));
    }
    let expected = total_pixels
        .checked_mul(4)
        .ok_or(BinaryDiffError::PixelLimitExceeded(MAX_DIFF_PIXELS))?;
    if before.len() != expected {
        return Err(BinaryDiffError::BufferLengthMismatch {
            expected,
            actual: before.len(),
        });
    }
    if after.len() != expected {
        return Err(BinaryDiffError::BufferLengthMismatch {
            expected,
            actual: after.len(),
        });
    }

    let mut heatmap = vec![0u8; expected];
    let mut changed_pixels = 0usize;
    for i in (0..expected).step_by(4) {
        let dr = before[i].abs_diff(after[i]);
        let dg = before[i + 1].abs_diff(after[i + 1]);
        let db = before[i + 2].abs_diff(after[i + 2]);
        let da = before[i + 3].abs_diff(after[i + 3]);
        if dr > threshold || dg > threshold || db > threshold || da > threshold {
            changed_pixels += 1;
            heatmap[i] = 239;
            heatmap[i + 1] = 68;
            heatmap[i + 2] = 68;
            heatmap[i + 3] = 255;
        } else {
            let luma = u8::try_from(
                (u16::from(after[i]) * 77
                    + u16::from(after[i + 1]) * 150
                    + u16::from(after[i + 2]) * 29)
                    >> 8,
            )
            .unwrap_or(0);
            let dimmed = luma.midpoint(255);
            heatmap[i] = dimmed;
            heatmap[i + 1] = dimmed;
            heatmap[i + 2] = dimmed;
            heatmap[i + 3] = 255;
        }
    }
    #[allow(clippy::cast_precision_loss)]
    let change_ratio = if total_pixels == 0 {
        0.0
    } else {
        changed_pixels as f64 / total_pixels as f64
    };
    Ok(BinaryVisualDiff {
        summary: VisualDiffSummary {
            width,
            height,
            changed_pixels,
            total_pixels,
            change_ratio,
        },
        heatmap,
    })
}

fn lcs_row(a: &[&str], b: &[&str], reverse: bool) -> Vec<usize> {
    let n = b.len();
    let mut prev = vec![0usize; n + 1];
    let mut curr = vec![0usize; n + 1];
    for i in 1..=a.len() {
        let ai = if reverse { a[a.len() - i] } else { a[i - 1] };
        for j in 1..=n {
            let bj = if reverse { b[n - j] } else { b[j - 1] };
            curr[j] = if ai == bj {
                prev[j - 1] + 1
            } else {
                prev[j].max(curr[j - 1])
            };
        }
        std::mem::swap(&mut prev, &mut curr);
        curr.fill(0);
    }
    prev
}

fn hirschberg(a: &[&str], b: &[&str], out: &mut Vec<TextDiffOp>) {
    let m = a.len();
    let n = b.len();
    if m == 0 {
        for &tok in b {
            out.push(TextDiffOp {
                kind: DiffOpKind::Insert,
                value: tok.to_string(),
            });
        }
        return;
    }
    if n == 0 {
        for &tok in a {
            out.push(TextDiffOp {
                kind: DiffOpKind::Delete,
                value: tok.to_string(),
            });
        }
        return;
    }
    if m == 1 {
        if let Some(pos) = b.iter().position(|&t| t == a[0]) {
            for &tok in &b[..pos] {
                out.push(TextDiffOp {
                    kind: DiffOpKind::Insert,
                    value: tok.to_string(),
                });
            }
            out.push(TextDiffOp {
                kind: DiffOpKind::Equal,
                value: a[0].to_string(),
            });
            for &tok in &b[pos + 1..] {
                out.push(TextDiffOp {
                    kind: DiffOpKind::Insert,
                    value: tok.to_string(),
                });
            }
        } else {
            out.push(TextDiffOp {
                kind: DiffOpKind::Delete,
                value: a[0].to_string(),
            });
            for &tok in b {
                out.push(TextDiffOp {
                    kind: DiffOpKind::Insert,
                    value: tok.to_string(),
                });
            }
        }
        return;
    }

    let mid = m / 2;
    let left = lcs_row(&a[..mid], b, false);
    let right = lcs_row(&a[mid..], b, true);
    let mut best_k = 0usize;
    let mut best_score = 0usize;
    for k in 0..=n {
        let score = left[k] + right[n - k];
        if score >= best_score {
            best_score = score;
            best_k = k;
        }
    }
    hirschberg(&a[..mid], &b[..best_k], out);
    hirschberg(&a[mid..], &b[best_k..], out);
}

/// Runs linear-space Hirschberg LCS diff on line-delimited strings.
pub fn diff_text_lines_linear(
    before: &str,
    after: &str,
) -> Result<TextDiffReport, BinaryDiffError> {
    let a: Vec<&str> = if before.is_empty() {
        Vec::new()
    } else {
        before.lines().collect()
    };
    let b: Vec<&str> = if after.is_empty() {
        Vec::new()
    } else {
        after.lines().collect()
    };
    if a.len() > MAX_DIFF_TOKENS || b.len() > MAX_DIFF_TOKENS {
        return Err(BinaryDiffError::TokenLimitExceeded(MAX_DIFF_TOKENS));
    }
    let mut ops = Vec::with_capacity(a.len().max(b.len()));
    hirschberg(&a, &b, &mut ops);
    let mut added_count = 0usize;
    let mut removed_count = 0usize;
    let mut unchanged_count = 0usize;
    for op in &ops {
        match op.kind {
            DiffOpKind::Insert => added_count += 1,
            DiffOpKind::Delete => removed_count += 1,
            DiffOpKind::Equal => unchanged_count += 1,
        }
    }
    let denom = added_count + removed_count + unchanged_count;
    #[allow(clippy::cast_precision_loss)]
    let change_ratio = if denom == 0 {
        0.0
    } else {
        (added_count + removed_count) as f64 / denom as f64
    };
    Ok(TextDiffReport {
        ops,
        added_count,
        removed_count,
        unchanged_count,
        change_ratio,
    })
}
