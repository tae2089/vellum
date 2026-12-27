//! Phase 104-2 (#1557): CCITT Group 3/4 fax linear decode limits, overflow safety, and parity.

use vellum_core::tiff_ccitt::{
    MAX_CCITT_EOL_BITS_FACTOR, MAX_CCITT_EOL_BITS_OVERHEAD, MAX_CCITT_MAKEUP_DIVISOR,
    MAX_CCITT_MAKEUP_OVERHEAD, MAX_CCITT_OUTPUT_BYTES, MAX_CCITT_ROW_STEP_FACTOR,
    MAX_CCITT_ROW_STEP_OVERHEAD, decode_tiff_ccitt, decode_tiff_ccitt_with_stats,
    max_ccitt_eol_bits, max_ccitt_row_steps, max_ccitt_run_makeups,
};

struct BitWriter {
    bytes: Vec<u8>,
    cur: u8,
    bits: u8,
}

impl BitWriter {
    fn new() -> Self {
        Self {
            bytes: Vec::new(),
            cur: 0,
            bits: 0,
        }
    }

    fn write(&mut self, value: u16, len: u8) {
        for i in (0..len).rev() {
            self.cur = (self.cur << 1) | u8::try_from((value >> i) & 1).unwrap_or(0);
            self.bits += 1;
            if self.bits == 8 {
                self.bytes.push(self.cur);
                self.cur = 0;
                self.bits = 0;
            }
        }
    }

    fn align_byte(&mut self) {
        if self.bits > 0 {
            self.cur <<= 8 - self.bits;
            self.bytes.push(self.cur);
            self.cur = 0;
            self.bits = 0;
        }
    }

    fn finish(mut self) -> Vec<u8> {
        self.align_byte();
        self.bytes
    }
}

fn encode_g3_1d_alternating(width: usize, height: usize, with_eol: bool) -> Vec<u8> {
    let mut bw = BitWriter::new();
    for _ in 0..height {
        if with_eol {
            bw.write(0x1, 12); // EOL
        } else {
            bw.align_byte();
        }
        let mut is_white = true;
        for _ in 0..width {
            if is_white {
                bw.write(0x7, 6); // W(1)
            } else {
                bw.write(0x2, 3); // B(1)
            }
            is_white = !is_white;
        }
    }
    bw.finish()
}

fn encode_g4_horizontal_alternating_on_white(width: usize) -> Vec<u8> {
    let mut bw = BitWriter::new();
    // Row 0 (ref is all white): repeated H(001) + W(1) + B(1) -> classic O(W^2) trap without run cache.
    for _ in 0..(width / 2) {
        bw.write(0x1, 3); // H mode
        bw.write(0x7, 6); // W(1)
        bw.write(0x2, 3); // B(1)
    }
    bw.finish()
}

fn encode_g4_v0_rows(width: usize, height: usize) -> Vec<u8> {
    let mut bw = BitWriter::new();
    // Row 0: alternating via H(W(1), B(1))
    for _ in 0..(width / 2) {
        bw.write(0x1, 3);
        bw.write(0x7, 6);
        bw.write(0x2, 3);
    }
    // Subsequent rows: identical via V(0) per transition
    for _ in 1..height {
        for _ in 0..width {
            bw.write(0x1, 1); // V(0)
        }
    }
    bw.finish()
}

#[test]
fn shared_constants_and_overflow_safe_helpers() {
    assert_eq!(MAX_CCITT_ROW_STEP_FACTOR, 4);
    assert_eq!(MAX_CCITT_ROW_STEP_OVERHEAD, 64);
    assert_eq!(MAX_CCITT_MAKEUP_DIVISOR, 64);
    assert_eq!(MAX_CCITT_MAKEUP_OVERHEAD, 4);
    assert_eq!(MAX_CCITT_EOL_BITS_FACTOR, 16);
    assert_eq!(MAX_CCITT_EOL_BITS_OVERHEAD, 256);
    assert_eq!(MAX_CCITT_OUTPUT_BYTES, 128 * 1024 * 1024);

    assert_eq!(max_ccitt_row_steps(8), 96);
    assert_eq!(max_ccitt_row_steps(1728), 6976);
    assert_eq!(max_ccitt_row_steps(usize::MAX), usize::MAX);
    assert_eq!(max_ccitt_run_makeups(8), 4);
    assert_eq!(max_ccitt_run_makeups(1728), 31);
    assert_eq!(max_ccitt_eol_bits(8), 384);
    assert_eq!(max_ccitt_eol_bits(usize::MAX), usize::MAX);

    assert_eq!(
        decode_tiff_ccitt(&[0x00], 0, 1, 0, 1),
        Err("invalid CCITT dimensions")
    );
    assert_eq!(
        decode_tiff_ccitt(&[0x00], 8, 0, 1, 1),
        Err("invalid CCITT dimensions")
    );
    assert_eq!(
        decode_tiff_ccitt(&[0x00], 1_000_000, 2_000, 0, 1),
        Err("CCITT output overflow")
    );
}

#[test]
fn caps_zero_length_runs_repeated_makeups_and_eol_search() {
    // G3 1D zero-length run loop: W(0)=0x35(8), B(0)=0x37(10) repeated 60 times (120 codes > 96 cap for width=8).
    let mut g3_zero = BitWriter::new();
    for _ in 0..60 {
        g3_zero.write(0x35, 8);
        g3_zero.write(0x37, 10);
    }
    assert_eq!(
        decode_tiff_ccitt(&g3_zero.finish(), 8, 1, 0, 1),
        Err("CCITT row work limit exceeded")
    );

    // G3 1D repeated makeup codes W(2560)=0x1f(12) — must reject without i32 overflow/panic.
    let mut g3_makeup = BitWriter::new();
    for _ in 0..10 {
        g3_makeup.write(0x1f, 12);
    }
    assert_eq!(
        decode_tiff_ccitt(&g3_makeup.finish(), 8, 1, 0, 1),
        Err("CCITT run makeup limit exceeded")
    );

    // G4 horizontal zero-length run loop: H(001) + W(0) + B(0) repeated 40 times (120 codes > 96 cap).
    let mut g4_zero = BitWriter::new();
    for _ in 0..40 {
        g4_zero.write(0x1, 3);
        g4_zero.write(0x35, 8);
        g4_zero.write(0x37, 10);
    }
    assert_eq!(
        decode_tiff_ccitt(&g4_zero.finish(), 8, 1, 1, 1),
        Err("CCITT row work limit exceeded")
    );

    // G4 vertical zero-progress loop: row 0 sets black at x=50; row 1 sends V(-3)=0x2(7) repeatedly.
    let mut g4_vert = BitWriter::new();
    g4_vert.write(0x1, 3); // H
    g4_vert.write(0x28, 8); // W(39)
    g4_vert.write(0x18, 9); // B(15)
    g4_vert.write(0x1, 1); // V(0) -> end
    for _ in 0..400 {
        g4_vert.write(0x2, 7); // V(-3) clamps back to start_x once near b1
    }
    assert_eq!(
        decode_tiff_ccitt(&g4_vert.finish(), 64, 2, 1, 1),
        Err("CCITT row work limit exceeded")
    );

    // G3 EOL search limit: 200 bytes of 0xFF (1600 bits > max_ccitt_eol_bits(8) = 384).
    let eol_spam = vec![0xffu8; 200];
    assert_eq!(
        decode_tiff_ccitt(&eol_spam, 8, 1, 2, 1),
        Err("CCITT EOL search limit exceeded")
    );
}

#[test]
fn safely_clamps_oversized_runs_exceeding_row_width() {
    // G3 1D: single W(2560) makeup + W(0) terminator on width=8 -> clamped safely to all white.
    let mut g3 = BitWriter::new();
    g3.write(0x1f, 12); // W(2560)
    g3.write(0x35, 8); // W(0)
    let out = decode_tiff_ccitt(&g3.finish(), 8, 1, 0, 1).expect("clamped g3");
    assert_eq!(out, vec![0x00]);

    // G4: H(001) + W(2560) + W(0) + B(2560) + B(0) on width=8 -> safely clamped to all white.
    let mut g4 = BitWriter::new();
    g4.write(0x1, 3); // H
    g4.write(0x1f, 12); // W(2560)
    g4.write(0x35, 8); // W(0)
    g4.write(0x1f, 12); // B(2560)
    g4.write(0x37, 10); // B(0)
    let out = decode_tiff_ccitt(&g4.finish(), 8, 1, 1, 1).expect("clamped g4");
    assert_eq!(out, vec![0x00]);
}

#[test]
fn deterministic_work_scales_linearly_with_width_and_height() {
    // 1. G3 1D alternating: doubling width W=256 -> W=512 keeps total work <= 2.05x.
    let g3_narrow = encode_g3_1d_alternating(256, 1, false);
    let g3_wide = encode_g3_1d_alternating(512, 1, false);
    let (out_narrow, stats_narrow) =
        decode_tiff_ccitt_with_stats(&g3_narrow, 256, 1, 0, 1).expect("g3 narrow");
    let (out_wide, stats_wide) =
        decode_tiff_ccitt_with_stats(&g3_wide, 512, 1, 0, 1).expect("g3 wide");
    assert!(out_narrow.iter().all(|&b| b == 0x55));
    assert!(out_wide.iter().all(|&b| b == 0x55));
    assert!(
        stats_wide.total_work() * 100 <= stats_narrow.total_work() * 205,
        "G3 width work exceeded 2.05x: {} vs {}",
        stats_wide.total_work(),
        stats_narrow.total_work()
    );

    // 2. G4 horizontal alternating on all-white ref (quadratic trap): ref_scans & work stay ~2x!
    let trap_narrow = encode_g4_horizontal_alternating_on_white(256);
    let trap_wide = encode_g4_horizontal_alternating_on_white(512);
    let (trap_out_narrow, trap_stats_narrow) =
        decode_tiff_ccitt_with_stats(&trap_narrow, 256, 1, 1, 1).expect("g4 narrow");
    let (trap_out_wide, trap_stats_wide) =
        decode_tiff_ccitt_with_stats(&trap_wide, 512, 1, 1, 1).expect("g4 wide");
    assert!(trap_out_narrow.iter().all(|&b| b == 0x55));
    assert!(trap_out_wide.iter().all(|&b| b == 0x55));
    assert!(trap_stats_narrow.ref_scans <= 256 * 2);
    assert!(trap_stats_wide.ref_scans <= 512 * 2);
    assert!(
        trap_stats_wide.total_work() * 100 <= trap_stats_narrow.total_work() * 205,
        "G4 width work exceeded 2.05x: {} vs {}",
        trap_stats_wide.total_work(),
        trap_stats_narrow.total_work()
    );
    assert!(
        trap_stats_wide.ref_scans * 100 <= trap_stats_narrow.ref_scans * 205,
        "G4 ref_scans exceeded 2.05x: {} vs {}",
        trap_stats_wide.ref_scans,
        trap_stats_narrow.ref_scans
    );

    // 3. G4 multi-row height doubling H=16 -> H=32 keeps work <= 2.05x.
    let rows_short = encode_g4_v0_rows(128, 16);
    let rows_tall = encode_g4_v0_rows(128, 32);
    let (_, stats_short) = decode_tiff_ccitt_with_stats(&rows_short, 128, 16, 1, 1).expect("short");
    let (_, stats_tall) = decode_tiff_ccitt_with_stats(&rows_tall, 128, 32, 1, 1).expect("tall");
    assert!(
        stats_tall.total_work() * 100 <= stats_short.total_work() * 205,
        "G4 height work exceeded 2.05x: {} vs {}",
        stats_tall.total_work(),
        stats_short.total_work()
    );
}

#[test]
fn valid_g3_1d_g3_2d_and_g4_parity_vectors() {
    // G3 1D EOL: W(4)=1011(4), B(3)=10(2), W(1)=000111(6) -> 0b00001110
    let mut g3_eol = BitWriter::new();
    g3_eol.write(0x1, 12);
    g3_eol.write(0xb, 4);
    g3_eol.write(0x2, 2);
    g3_eol.write(0x7, 6);
    let (out, stats) = decode_tiff_ccitt_with_stats(&g3_eol.finish(), 8, 1, 2, 1).expect("g3 eol");
    assert_eq!(out, vec![0b0000_1110]);
    assert_eq!(stats.rows_decoded, 1);
    assert_eq!(stats.row_steps, 3);
    assert_eq!(stats.eol_bits, 12);
    assert_eq!(stats.pixels_filled, 3);

    // G3 2D: row 0 is 1D (tag=1), row 1 is 2D (tag=0) with V(0) V(0) V(0)
    let mut g3_2d = BitWriter::new();
    g3_2d.write(0x1, 12); // EOL
    g3_2d.write(1, 1); // 1D tag
    g3_2d.write(0xb, 4); // W(4)
    g3_2d.write(0x2, 2); // B(3)
    g3_2d.write(0x7, 6); // W(1)
    g3_2d.write(0x1, 12); // EOL
    g3_2d.write(0, 1); // 2D tag
    g3_2d.write(0x1, 1); // V(0) -> x=4
    g3_2d.write(0x1, 1); // V(0) -> x=7
    g3_2d.write(0x1, 1); // V(0) -> x=8
    let (out_2d, stats_2d) =
        decode_tiff_ccitt_with_stats(&g3_2d.finish(), 8, 2, 6, 1).expect("g3 2d");
    assert_eq!(out_2d, vec![0b0000_1110, 0b0000_1110]);
    assert_eq!(stats_2d.rows_decoded, 2);

    // G4 2 rows: H(W(4), B(3)) + V(0) then V(0) V(0) V(0)
    let mut g4 = BitWriter::new();
    g4.write(0x1, 3); // H
    g4.write(0xb, 4); // W(4)
    g4.write(0x2, 2); // B(3)
    g4.write(0x1, 1); // V(0) -> x=8
    g4.write(0x1, 1); // V(0) -> x=4
    g4.write(0x1, 1); // V(0) -> x=7
    g4.write(0x1, 1); // V(0) -> x=8
    let (out_g4, stats_g4) = decode_tiff_ccitt_with_stats(&g4.finish(), 8, 2, 1, 1).expect("g4");
    assert_eq!(out_g4, vec![0b0000_1110, 0b0000_1110]);
    assert_eq!(stats_g4.rows_decoded, 2);
    assert_eq!(stats_g4.row_steps, 7);
    assert_eq!(stats_g4.pixels_filled, 6);
}
