//! Zero-allocation packed `(row, col)` cell map replacing `BTreeMap<String, XlsxCell>`.

use std::collections::HashMap;
use std::collections::hash_map::{Entry, Iter, Values, ValuesMut};
use std::hash::{BuildHasher, Hasher};
use std::ops::Index;

use serde::ser::SerializeMap;
use serde::{Serialize, Serializer};

use crate::xlsx::types::XlsxCell;

const FX_SEED: u64 = 0x517c_c1b7_2722_0a95;

#[inline]
const fn splitmix64(mut x: u64) -> u64 {
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

#[derive(Debug, Clone, Copy, Default)]
pub struct FxHasher {
    hash: u64,
}

impl Hasher for FxHasher {
    #[inline]
    fn finish(&self) -> u64 {
        self.hash
    }

    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        let mut h = self.hash;
        for &b in bytes {
            h = (h.rotate_left(5) ^ u64::from(b)).wrapping_mul(FX_SEED);
        }
        self.hash = splitmix64(h);
    }

    #[inline]
    fn write_u64(&mut self, val: u64) {
        self.hash = splitmix64(self.hash ^ val);
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct FxBuildHasher;

impl BuildHasher for FxBuildHasher {
    type Hasher = FxHasher;

    #[inline]
    fn build_hasher(&self) -> Self::Hasher {
        FxHasher::default()
    }
}

#[inline]
#[must_use]
pub const fn cell_key(row: u32, col: u32) -> u64 {
    ((row as u64) << 32) | (col as u64)
}

#[inline]
fn parse_cell_key(key: &str) -> Option<u64> {
    let (r, c) = key.split_once(':')?;
    let row = r.parse::<u32>().ok()?;
    let col = c.parse::<u32>().ok()?;
    Some(cell_key(row, col))
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct XlsxCellMap {
    inner: HashMap<u64, XlsxCell, FxBuildHasher>,
}

impl XlsxCellMap {
    #[inline]
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    #[inline]
    #[must_use]
    pub fn with_capacity(cap: usize) -> Self {
        Self {
            inner: HashMap::with_capacity_and_hasher(cap, FxBuildHasher),
        }
    }

    #[inline]
    pub fn insert_rc(&mut self, row: u32, col: u32, cell: XlsxCell) -> Option<XlsxCell> {
        self.inner.insert(cell_key(row, col), cell)
    }

    #[inline]
    #[must_use]
    pub fn get_rc(&self, row: u32, col: u32) -> Option<&XlsxCell> {
        self.inner.get(&cell_key(row, col))
    }

    #[inline]
    pub fn get_mut_rc(&mut self, row: u32, col: u32) -> Option<&mut XlsxCell> {
        self.inner.get_mut(&cell_key(row, col))
    }

    #[inline]
    pub fn entry_rc(&mut self, row: u32, col: u32) -> Entry<'_, u64, XlsxCell> {
        self.inner.entry(cell_key(row, col))
    }

    #[must_use]
    pub fn get(&self, key: &str) -> Option<&XlsxCell> {
        let k = parse_cell_key(key)?;
        self.inner.get(&k)
    }

    #[must_use]
    pub fn contains_key(&self, key: &str) -> bool {
        parse_cell_key(key).is_some_and(|k| self.inner.contains_key(&k))
    }

    #[inline]
    #[must_use]
    pub fn len(&self) -> usize {
        self.inner.len()
    }

    #[inline]
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.inner.is_empty()
    }

    #[inline]
    pub fn values(&self) -> Values<'_, u64, XlsxCell> {
        self.inner.values()
    }

    #[inline]
    pub fn values_mut(&mut self) -> ValuesMut<'_, u64, XlsxCell> {
        self.inner.values_mut()
    }

    #[inline]
    pub fn iter(&self) -> Iter<'_, u64, XlsxCell> {
        self.inner.iter()
    }

    pub fn iter_rc(&self) -> impl Iterator<Item = (u32, u32, &XlsxCell)> {
        self.inner.iter().map(|(&k, v)| {
            #[allow(clippy::cast_possible_truncation)]
            let row = (k >> 32) as u32;
            #[allow(clippy::cast_possible_truncation)]
            let col = k as u32;
            (row, col, v)
        })
    }
}

impl<'a> IntoIterator for &'a XlsxCellMap {
    type Item = (&'a u64, &'a XlsxCell);
    type IntoIter = Iter<'a, u64, XlsxCell>;

    #[inline]
    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}

impl Index<&str> for XlsxCellMap {
    type Output = XlsxCell;

    fn index(&self, key: &str) -> &Self::Output {
        self.get(key)
            .unwrap_or_else(|| panic!("no cell found for key `{key}`"))
    }
}

impl Serialize for XlsxCellMap {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut entries: Vec<(u64, &XlsxCell)> = self.inner.iter().map(|(&k, v)| (k, v)).collect();
        entries.sort_unstable_by_key(|&(k, _)| k);
        let mut map = serializer.serialize_map(Some(entries.len()))?;
        for (k, cell) in entries {
            #[allow(clippy::cast_possible_truncation)]
            let row = (k >> 32) as u32;
            #[allow(clippy::cast_possible_truncation)]
            let col = k as u32;
            if cell.cell_ref.is_empty() {
                let mut filled = cell.clone();
                filled.cell_ref = format!(
                    "{}{}",
                    crate::xlsx_stream::col_index_to_letters(col),
                    row + 1
                );
                map.serialize_entry(&format!("{row}:{col}"), &filled)?;
            } else {
                map.serialize_entry(&format!("{row}:{col}"), cell)?;
            }
        }
        map.end()
    }
}
