//! Single-pass streaming DXF parser supporting `BLOCKS`/`INSERT`, `LINE`, `CIRCLE`, `ARC`,
//! `ELLIPSE`, `LWPOLYLINE`, `POLYLINE`, `TEXT`/`MTEXT`, `SPLINE`, `HATCH`, `colorIndex`, and
//! truecolor (`420`) (#1413, #1647, #1649, #1650).

use std::collections::BTreeMap;

use crate::cad_text_lines;

use crate::dxf_advanced::{DxfBlockDef, RawDxfItem, expand_insert_items};
use crate::dxf_stream_builder::EntityBuilder;
pub use crate::dxf_types::{
    DxfPoint, DxfStreamDocument, DxfStreamEntity, DxfStreamError, MAX_DXF_ENTITIES,
};

#[derive(PartialEq, Eq)]
enum Section {
    None,
    Blocks,
    Entities,
}

fn push_flushed(
    builder: &mut EntityBuilder,
    section: &Section,
    cur_block: &mut Option<(String, DxfBlockDef)>,
    raw_entities: &mut Vec<RawDxfItem>,
    warnings: &mut Vec<String>,
) {
    let items = builder.flush(warnings);
    if items.is_empty() {
        return;
    }
    match section {
        Section::Blocks => {
            if let Some((_, def)) = cur_block.as_mut() {
                def.items.extend(items);
            }
        }
        Section::Entities => raw_entities.extend(items),
        Section::None => {}
    }
}

fn dedup_layers(entities: &[DxfStreamEntity]) -> Vec<String> {
    let mut layer_map: BTreeMap<String, String> = BTreeMap::new();
    for e in entities {
        let name = e.layer();
        layer_map
            .entry(name.to_ascii_uppercase())
            .or_insert_with(|| name.to_string());
    }
    layer_map.into_values().collect()
}

fn handle_block_header_pair(code: i32, val: &str, cur_block: &mut Option<(String, DxfBlockDef)>) {
    if let Some((name, def)) = cur_block.as_mut() {
        match code {
            2 => *name = val.to_string(),
            10 => def.base_x = val.parse().unwrap_or(def.base_x),
            20 => def.base_y = val.parse().unwrap_or(def.base_y),
            _ => {}
        }
    }
}

/// Streams DXF ASCII group-code pairs into typed CAD entities and sorted layer names,
/// expanding `BLOCKS`/`INSERT` references and tessellating `SPLINE`, `HATCH`, and `POLYLINE`.
pub fn parse_dxf_stream(input: &str) -> Result<DxfStreamDocument, DxfStreamError> {
    let mut lines = cad_text_lines::lines(input);
    let mut blocks: BTreeMap<String, DxfBlockDef> = BTreeMap::new();
    let mut raw_entities: Vec<RawDxfItem> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut cur_block: Option<(String, DxfBlockDef)> = None;
    let mut in_block_header = false;
    let mut section = if !input.contains("ENTITIES") && !input.contains("BLOCKS") {
        Section::Entities
    } else {
        Section::None
    };
    let mut expect_section_name = false;
    let mut builder = EntityBuilder::default();

    while let Some(code_line) = lines.next() {
        let Some(val_line) = lines.next() else { break };
        let Ok(code) = code_line.trim().parse::<i32>() else {
            continue;
        };
        let val = val_line.trim();
        if section == Section::None {
            if code == 0 && val == "SECTION" {
                expect_section_name = true;
            } else if expect_section_name && code == 2 {
                section = match val {
                    "BLOCKS" => Section::Blocks,
                    "ENTITIES" => Section::Entities,
                    _ => Section::None,
                };
                expect_section_name = false;
            } else if code == 0 {
                expect_section_name = false;
            }
            continue;
        }
        expect_section_name = false;
        if code == 0 {
            if builder.kind == "POLYLINE" && val == "VERTEX" {
                builder.polyline.begin_vertex();
                continue;
            }
            if builder.kind == "POLYLINE" && val == "SEQEND" {
                push_flushed(
                    &mut builder,
                    &section,
                    &mut cur_block,
                    &mut raw_entities,
                    &mut warnings,
                );
                continue;
            }
            push_flushed(
                &mut builder,
                &section,
                &mut cur_block,
                &mut raw_entities,
                &mut warnings,
            );
            in_block_header = false;
            if val == "ENDSEC" || val == "EOF" {
                if let Some((name, def)) = cur_block.take() {
                    blocks.insert(name, def);
                }
                if val == "EOF" || section == Section::Entities {
                    break;
                }
                section = Section::None;
            } else if section == Section::Blocks && val == "BLOCK" {
                cur_block = Some((String::new(), DxfBlockDef::default()));
                in_block_header = true;
            } else if section == Section::Blocks && val == "ENDBLK" {
                if let Some((name, def)) = cur_block.take()
                    && !name.is_empty()
                {
                    blocks.insert(name, def);
                }
            } else {
                builder.reset(val);
            }
        } else if in_block_header {
            handle_block_header_pair(code, val, &mut cur_block);
        } else if !builder.kind.is_empty() {
            builder.apply_pair(code, val);
        }
    }
    push_flushed(
        &mut builder,
        &section,
        &mut cur_block,
        &mut raw_entities,
        &mut warnings,
    );

    let (entities, truncated) = expand_insert_items(&raw_entities, &blocks, &mut warnings);
    let layers = dedup_layers(&entities);
    Ok(DxfStreamDocument {
        entities,
        layers,
        truncated,
        warnings,
    })
}
