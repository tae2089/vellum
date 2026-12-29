//! Content-stream state machine for lossless Type 3 redaction.

use std::collections::BTreeMap;

use super::font_metrics::{
    IDENTITY_MATRIX, Matrix6, RectBox, ResolvedResources, mul_matrix, transform_box,
};
use super::form_xobject::{DoOutcome, handle_do_operator};
use super::mc_helpers::{
    get_font_metrics, handle_emc, intersect_clip, mc_dict_has_secret, push_path_command,
    strip_mc_props_dict,
};
use super::stream_ops::{
    GraphicsState, McFrame, RewriteStreamResult, StreamRewriteContext, SubPathBuf, flush_path,
    format_num, process_text_array,
};
use super::tokenizer::{StreamToken, decode_pdf_name, tokenize_content_stream};

const MAX_FORM_DEPTH: usize = 32;

struct WalkState<'a> {
    stack: Vec<GraphicsState>,
    gs: GraphicsState,
    tm: Matrix6,
    tlm: Matrix6,
    operands: Vec<StreamToken>,
    out: Vec<String>,
    subpaths: Vec<SubPathBuf>,
    pending_clip: Option<String>,
    mc_stack: Vec<McFrame>,
    extra_x_objects: BTreeMap<String, u32>,
    extra_properties: BTreeMap<String, u32>,
    local_changed: bool,
    resources: &'a ResolvedResources,
    depth: usize,
}

impl WalkState<'_> {
    fn emit_op(&mut self, op: &str) {
        if self.operands.is_empty() {
            self.out.push(op.to_string());
        } else {
            let args = self
                .operands
                .iter()
                .map(StreamToken::raw)
                .collect::<Vec<_>>()
                .join(" ");
            self.out.push(format!("{args} {op}"));
        }
    }

    fn mark_touched(&mut self) {
        self.local_changed = true;
        for f in &mut self.mc_stack {
            f.touched = true;
        }
    }

    fn apply_state_op(&mut self, op: &str, nums: &[f64], ctx: &mut StreamRewriteContext) -> bool {
        match op {
            "q" => self.stack.push(self.gs.clone()),
            "Q" => {
                if let Some(prev) = self.stack.pop() {
                    self.gs = prev;
                }
            }
            "cm" if nums.len() == 6 => {
                self.gs.ctm = mul_matrix(
                    self.gs.ctm,
                    [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]],
                );
            }
            "BT" => {
                self.tm = IDENTITY_MATRIX;
                self.tlm = IDENTITY_MATRIX;
            }
            "Tf" if self.operands.len() >= 2 => {
                if let Some(StreamToken::Name { raw }) = self.operands.get(self.operands.len() - 2)
                {
                    self.gs.font_name = decode_pdf_name(raw);
                }
                if let Some(StreamToken::Number { value, .. }) = self.operands.last() {
                    self.gs.font_size = *value;
                }
                if let Some(font) = get_font_metrics(&self.gs.font_name, self.resources, ctx) {
                    ctx.touched_fonts.insert(font.obj_num);
                }
            }
            "w" if !nums.is_empty() => self.gs.line_width = nums[0],
            "Tc" if !nums.is_empty() => self.gs.char_space = nums[0],
            "Tw" if !nums.is_empty() => self.gs.word_space = nums[0],
            "Tz" if !nums.is_empty() => self.gs.h_scale = nums[0],
            "TL" if !nums.is_empty() => self.gs.leading = nums[0],
            "Ts" if !nums.is_empty() => self.gs.rise = nums[0],
            _ => return false,
        }
        self.emit_op(op);
        true
    }

    fn apply_text_pos_op(&mut self, op: &str, nums: &[f64]) -> bool {
        match op {
            "Td" | "TD" if nums.len() >= 2 => {
                if op == "TD" {
                    self.gs.leading = -nums[1];
                }
                self.tlm = mul_matrix(self.tlm, [1.0, 0.0, 0.0, 1.0, nums[0], nums[1]]);
                self.tm = self.tlm;
            }
            "Tm" if nums.len() == 6 => {
                self.tm = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
                self.tlm = self.tm;
            }
            "T*" => {
                self.tlm = mul_matrix(self.tlm, [1.0, 0.0, 0.0, 1.0, 0.0, -self.gs.leading]);
                self.tm = self.tlm;
            }
            _ => return false,
        }
        self.emit_op(op);
        true
    }

    fn apply_text_show_op(
        &mut self,
        op: &str,
        nums: &[f64],
        ctx: &mut StreamRewriteContext,
    ) -> Option<bool> {
        if !matches!(op, "Tj" | "TJ" | "'" | "\"") {
            return Some(false);
        }
        let font = get_font_metrics(&self.gs.font_name, self.resources, ctx)?;
        let mut prefix = String::new();
        if op == "'" || op == "\"" {
            if op == "\"" {
                self.gs.word_space = nums.first().copied().unwrap_or(0.0);
                self.gs.char_space = nums.get(1).copied().unwrap_or(0.0);
                prefix = format!(
                    "{} Tw {} Tc ",
                    format_num(self.gs.word_space),
                    format_num(self.gs.char_space)
                );
            }
            self.tlm = mul_matrix(self.tlm, [1.0, 0.0, 0.0, 1.0, 0.0, -self.gs.leading]);
            self.tm = self.tlm;
            prefix.push_str("T*\n");
        }
        let arg = self.operands.last();
        let slice: &[StreamToken] = match (op, arg) {
            ("TJ", Some(StreamToken::Array { items, .. })) => items.as_slice(),
            (_, Some(tok)) => std::slice::from_ref(tok),
            _ => &[],
        };
        let (rewritten, next_tm, dropped) =
            process_text_array(slice, &font, &self.gs, self.tm, &ctx.boxes);
        self.tm = next_tm;
        if dropped > 0 {
            ctx.modified = true;
            ctx.removed_count += dropped;
            ctx.dropped_text_count += dropped;
            if self.depth > 0 {
                ctx.dropped_in_form_count += dropped;
            }
            self.mark_touched();
            self.out.push(format!("{prefix}{rewritten}"));
        } else {
            self.emit_op(op);
        }
        Some(true)
    }

    fn apply_path_or_mc_op(&mut self, op: &str, ctx: &mut StreamRewriteContext) -> bool {
        if matches!(op, "m" | "l" | "c" | "v" | "y" | "h" | "re") {
            push_path_command(op, &self.operands, &mut self.subpaths);
            return true;
        }
        if op == "W" || op == "W*" {
            self.pending_clip = Some(op.to_string());
            return true;
        }
        if matches!(
            op,
            "n" | "S" | "s" | "f" | "F" | "f*" | "B" | "B*" | "b" | "b*"
        ) {
            let (new_clip, touched) = flush_path(
                op,
                &self.subpaths,
                self.pending_clip.as_deref(),
                &self.gs,
                ctx,
                &mut self.out,
            );
            if touched {
                self.mark_touched();
            }
            self.gs.clip_box = intersect_clip(self.gs.clip_box, new_clip);
            self.subpaths.clear();
            self.pending_clip = None;
            return true;
        }
        if op == "sh" {
            if self
                .gs
                .clip_box
                .is_none_or(|cb| ctx.boxes.iter().any(|&b| cb.intersects(b)))
            {
                ctx.modified = true;
                ctx.removed_count += 1;
                self.mark_touched();
            } else {
                self.emit_op(op);
            }
            return true;
        }
        if op == "BMC" || op == "BDC" {
            let (props_raw, props_name) = match (op, self.operands.last()) {
                ("BDC", Some(StreamToken::Dict { raw })) => (Some(raw.clone()), None),
                ("BDC", Some(StreamToken::Name { raw })) => (None, Some(decode_pdf_name(raw))),
                _ => (None, None),
            };
            self.mc_stack.push(McFrame {
                out_index: self.out.len(),
                props_raw,
                props_name,
                touched: false,
            });
            self.emit_op(op);
            return true;
        }
        if op == "EMC" {
            if handle_emc(
                self.mc_stack.pop(),
                self.resources,
                ctx,
                &mut self.extra_properties,
                &mut self.out,
            ) {
                self.local_changed = true;
            }
            self.emit_op(op);
            return true;
        }
        if op == "DP" {
            if let Some(StreamToken::Dict { raw }) = self.operands.last()
                && mc_dict_has_secret(raw, &ctx.redacted_tokens)
            {
                let stripped = strip_mc_props_dict(raw);
                let head = self.operands[..self.operands.len() - 1]
                    .iter()
                    .map(StreamToken::raw)
                    .collect::<Vec<_>>()
                    .join(" ");
                self.out
                    .push(format!("{head} {stripped} DP").trim().to_string());
                self.local_changed = true;
            } else {
                self.emit_op(op);
            }
            return true;
        }
        false
    }
}

pub(crate) fn redact_content_stream(
    stream_bytes: &[u8],
    resources: &ResolvedResources,
    initial_ctm: Matrix6,
    ctx: &mut StreamRewriteContext,
    depth: usize,
) -> Option<RewriteStreamResult> {
    if depth > MAX_FORM_DEPTH {
        return None;
    }
    let tokens = tokenize_content_stream(stream_bytes)?;
    let mut st = WalkState {
        stack: Vec::new(),
        gs: GraphicsState {
            ctm: initial_ctm,
            line_width: 1.0,
            clip_box: None,
            font_name: String::new(),
            font_size: 12.0,
            char_space: 0.0,
            word_space: 0.0,
            h_scale: 100.0,
            leading: 0.0,
            rise: 0.0,
        },
        tm: IDENTITY_MATRIX,
        tlm: IDENTITY_MATRIX,
        operands: Vec::new(),
        out: Vec::new(),
        subpaths: Vec::new(),
        pending_clip: None,
        mc_stack: Vec::new(),
        extra_x_objects: BTreeMap::new(),
        extra_properties: BTreeMap::new(),
        local_changed: false,
        resources,
        depth,
    };
    for tok in tokens {
        match tok {
            StreamToken::InlineImage { raw } => {
                let img_box = transform_box(
                    RectBox {
                        left: 0.0,
                        bottom: 0.0,
                        right: 1.0,
                        top: 1.0,
                    },
                    st.gs.ctm,
                );
                if ctx.boxes.iter().any(|&b| img_box.intersects(b)) {
                    ctx.modified = true;
                    ctx.removed_count += 1;
                    st.mark_touched();
                } else {
                    st.out.push(raw);
                }
                st.operands.clear();
            }
            StreamToken::Op { raw } => {
                let nums: Vec<f64> = st
                    .operands
                    .iter()
                    .filter_map(|t| match t {
                        StreamToken::Number { value, .. } => Some(*value),
                        _ => None,
                    })
                    .collect();
                let handled = st.apply_state_op(&raw, &nums, ctx)
                    || st.apply_text_pos_op(&raw, &nums)
                    || st.apply_path_or_mc_op(&raw, ctx);
                if !handled {
                    match st.apply_text_show_op(&raw, &nums, ctx)? {
                        true => {}
                        false if raw == "Do" && !st.operands.is_empty() => {
                            match handle_do_operator(
                                &st.operands,
                                st.resources,
                                &st.gs,
                                ctx,
                                &mut st.extra_x_objects,
                                &mut st.out,
                                st.depth,
                                redact_content_stream,
                            ) {
                                DoOutcome::Fail => return None,
                                DoOutcome::Changed => st.local_changed = true,
                                DoOutcome::Unchanged => {}
                            }
                        }
                        false => st.emit_op(&raw),
                    }
                }
                st.operands.clear();
            }
            other => st.operands.push(other),
        }
    }
    Some(RewriteStreamResult {
        bytes: super::pdf_parse::string_to_latin1(&st.out.join("\n")),
        extra_x_objects: st.extra_x_objects,
        extra_properties: st.extra_properties,
        changed: st.local_changed,
    })
}
