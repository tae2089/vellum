use super::PptxCommentRect;

pub(super) type Position = (Option<f64>, Option<f64>);
type Point = (f64, f64);

// Only the fallback grid uses integer thousandths of a slide. Authored coordinates retain their precision.
const SLIDE: u32 = 1000;
const MARKER_WIDTH: u32 = 35;
const MARKER_HEIGHT: u32 = 45;
const RIGHT_MARGIN_ANCHOR: u32 = 900;
const TOP_MARGIN_ANCHOR: u32 = 80;
const ROW_STEP: u32 = 60;
const COLUMN_STEP: u32 = MARKER_WIDTH + ROW_STEP - MARKER_HEIGHT;
const WIDTH: f64 = MARKER_WIDTH as f64 / SLIDE as f64;
const HEIGHT: f64 = MARKER_HEIGHT as f64 / SLIDE as f64;

fn rect((x, y): Point) -> PptxCommentRect {
    PptxCommentRect {
        x,
        y,
        width: WIDTH,
        height: HEIGHT,
    }
}

fn overlaps_axis(a: f64, b: f64, extent: f64) -> bool {
    a < b + extent && b < a + extent
}

fn overlaps_sorted(starts: &[f64], start: f64, extent: f64) -> bool {
    starts
        .get(starts.partition_point(|value| *value + extent <= start))
        .is_some_and(|value| *value < start + extent)
}

struct Slots {
    columns: Vec<f64>,
    rows: Vec<f64>,
    blocked_columns: Vec<Vec<f64>>,
    blocked_rows: Vec<Vec<f64>>,
}

impl Slots {
    fn new(authored: &[Point]) -> Self {
        let columns: Vec<_> = (0..=RIGHT_MARGIN_ANCHOR / COLUMN_STEP)
            .map(|i| f64::from(RIGHT_MARGIN_ANCHOR - i * COLUMN_STEP) / f64::from(SLIDE))
            .collect();
        let rows: Vec<_> = (0..=(SLIDE - MARKER_HEIGHT - TOP_MARGIN_ANCHOR) / ROW_STEP)
            .map(|i| f64::from(TOP_MARGIN_ANCHOR + i * ROW_STEP) / f64::from(SLIDE))
            .collect();
        let blocked_columns = columns
            .iter()
            .map(|x| {
                let mut ys: Vec<_> = authored
                    .iter()
                    .filter(|p| overlaps_axis(*x, p.0, WIDTH))
                    .map(|p| p.1)
                    .collect();
                ys.sort_by(f64::total_cmp);
                ys
            })
            .collect();
        let blocked_rows = rows
            .iter()
            .map(|y| {
                let mut xs: Vec<_> = authored
                    .iter()
                    .filter(|p| overlaps_axis(*y, p.1, HEIGHT))
                    .map(|p| p.0)
                    .collect();
                xs.sort_by(f64::total_cmp);
                xs
            })
            .collect();
        Self {
            columns,
            rows,
            blocked_columns,
            blocked_rows,
        }
    }

    fn candidates(&self, (x, y): Position) -> Vec<Point> {
        if let Some(y) = y {
            return self
                .columns
                .iter()
                .zip(&self.blocked_columns)
                .filter(|(_, blocked)| !overlaps_sorted(blocked, y, HEIGHT))
                .map(|(x, _)| (*x, y))
                .collect();
        }
        let columns = x
            .as_ref()
            .map_or(self.columns.as_slice(), std::slice::from_ref);
        columns
            .iter()
            .flat_map(|x| {
                self.rows
                    .iter()
                    .zip(&self.blocked_rows)
                    .filter(|(_, blocked)| !overlaps_sorted(blocked, *x, WIDTH))
                    .map(move |(y, _)| (*x, *y))
            })
            .collect()
    }
}

/// Reserves authored anchors up front and fills missing coordinates in document order.
pub(super) fn place_comments(positions: &[Position]) -> Vec<PptxCommentRect> {
    let authored: Vec<_> = positions.iter().filter_map(|(x, y)| x.zip(*y)).collect();
    if authored.len() == positions.len() {
        return authored.into_iter().map(rect).collect();
    }
    let slots = Slots::new(&authored);
    let mut free = slots.candidates((None, None)).into_iter();
    let mut placed: Vec<Point> = Vec::new();
    positions
        .iter()
        .map(|&(x, y)| {
            if let Some(point) = x.zip(y) {
                return rect(point);
            }
            let mut available = |&(x, y): &Point| {
                !placed
                    .iter()
                    .any(|&(px, py)| overlaps_axis(x, px, WIDTH) && overlaps_axis(y, py, HEIGHT))
            };
            let chosen = if x.is_none() && y.is_none() {
                free.find(&mut available)
            } else {
                slots.candidates((x, y)).into_iter().find(&mut available)
            };
            if let Some(point) = chosen {
                placed.push(point);
                return rect(point);
            }
            // The bounded grid is full for these coordinates. The review panel retains each comment.
            rect((x.unwrap_or(slots.columns[0]), y.unwrap_or(slots.rows[0])))
        })
        .collect()
}
