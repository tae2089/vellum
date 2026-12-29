use vellum_core::model3d::{
    ClipAxis, ClipPlane3d, FallbackReason, KeepSide, MAX_RASTER_PIXELS, Mesh3dData, Model3dStore,
    RasterScratch, RenderBudget, clip_mesh_by_plane, compute_bounds, compute_raster_size,
    rasterize_mesh_into,
};

fn make_mesh(
    positions: Vec<f32>,
    indices: Vec<u32>,
    face_colors: Option<Vec<Option<[u8; 3]>>>,
) -> Mesh3dData {
    let (center, radius) = compute_bounds(&positions);
    Mesh3dData {
        positions,
        indices,
        face_colors,
        center,
        radius,
    }
}

#[test]
fn computes_raster_size_and_enforces_pixel_cap() {
    let s1 = compute_raster_size(640, 480, 1.0, 1.0, MAX_RASTER_PIXELS);
    assert_eq!((s1.width, s1.height, s1.capped), (640, 480, false));

    let s2 = compute_raster_size(640, 480, 4.0, 1.0, MAX_RASTER_PIXELS);
    assert_eq!((s2.width, s2.height, s2.capped), (2560, 1920, false));

    let capped = compute_raster_size(640, 480, 4.0, 2.0, MAX_RASTER_PIXELS);
    assert!(capped.capped);
    assert!((capped.width as usize) * (capped.height as usize) <= MAX_RASTER_PIXELS);
}

#[test]
fn clips_plane_drops_zero_area_and_preserves_colors() {
    let tri = make_mesh(
        vec![0.0, 0.0, 0.0, 0.0, 1.0, 0.0, -1.0, 0.0, 0.0],
        vec![0, 1, 2],
        Some(vec![Some([255, 0, 0])]),
    );
    let edge_hit = clip_mesh_by_plane(
        &tri,
        ClipPlane3d {
            axis: ClipAxis::X,
            position: 0.0,
            keep_side: KeepSide::Positive,
        },
    );
    assert_eq!(edge_hit.face_count(), 0);

    let half = clip_mesh_by_plane(
        &tri,
        ClipPlane3d {
            axis: ClipAxis::X,
            position: -0.5,
            keep_side: KeepSide::Positive,
        },
    );
    assert!(half.face_count() > 0);
    assert_eq!(
        half.face_colors.as_ref().expect("colors preserved")[0],
        Some([255, 0, 0])
    );
}

#[test]
fn preserves_z_buffer_occlusion_regardless_of_face_order() {
    let positions = vec![
        -1.0, -1.0, 1.0, 1.0, -1.0, 1.0, 1.0, 1.0, 1.0, -1.0, 1.0, 1.0, -1.0, -1.0, -1.0, 1.0,
        -1.0, -1.0, 1.0, 1.0, -1.0, -1.0, 1.0, -1.0,
    ];
    let front_then_back = make_mesh(
        positions.clone(),
        vec![0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7],
        Some(vec![
            Some([255, 0, 0]),
            Some([255, 0, 0]),
            Some([0, 0, 255]),
            Some([0, 0, 255]),
        ]),
    );
    let back_then_front = make_mesh(
        positions,
        vec![4, 6, 7, 4, 5, 6, 0, 2, 3, 0, 1, 2],
        Some(vec![
            Some([0, 0, 255]),
            Some([0, 0, 255]),
            Some([255, 0, 0]),
            Some([255, 0, 0]),
        ]),
    );
    let mut sa = RasterScratch::default();
    let mut sb = RasterScratch::default();
    let st_a = rasterize_mesh_into(
        &front_then_back,
        &mut sa,
        80,
        60,
        0.25,
        0.2,
        1.0,
        None,
        RenderBudget::default(),
    )
    .expect("render A");
    let st_b = rasterize_mesh_into(
        &back_then_front,
        &mut sb,
        80,
        60,
        0.25,
        0.2,
        1.0,
        None,
        RenderBudget::default(),
    )
    .expect("render B");
    assert!(!st_a.simplified);
    assert!(!st_b.simplified);
    assert_eq!(sa.pixels, sb.pixels);
}

#[test]
fn enforces_render_budgets_and_store_handles() {
    let quad = make_mesh(
        vec![
            -1.0, -1.0, 0.0, 1.0, -1.0, 0.0, 1.0, 1.0, 0.0, -1.0, 1.0, 0.0,
        ],
        vec![0, 1, 2, 0, 2, 3],
        None,
    );
    let mut store = Model3dStore::new();
    let handle = store.insert(quad).expect("insert quad");
    assert!(handle > 0);
    assert_eq!(store.len(), 1);

    let (face_stats, face_rgba) = store
        .render(
            handle,
            160,
            120,
            0.0,
            0.0,
            1.0,
            None,
            RenderBudget {
                max_faces: 1,
                max_pixel_steps: 12_000_000,
            },
        )
        .expect("faces budget render");
    assert!(face_stats.simplified);
    assert_eq!(face_stats.fallback_reason, Some(FallbackReason::Faces));
    assert!(face_rgba.is_none());

    let (step_stats, step_rgba) = store
        .render(
            handle,
            320,
            240,
            0.0,
            0.0,
            1.0,
            None,
            RenderBudget {
                max_faces: 100,
                max_pixel_steps: 100,
            },
        )
        .expect("steps budget render");
    assert!(step_stats.simplified);
    assert_eq!(step_stats.fallback_reason, Some(FallbackReason::PixelSteps));
    assert!(step_rgba.is_none());

    let (ok_stats, ok_rgba) = store
        .render(handle, 80, 60, 0.0, 0.0, 1.0, None, RenderBudget::default())
        .expect("ok render");
    assert!(!ok_stats.simplified);
    assert_eq!(ok_rgba.expect("rgba buffer").len(), 80 * 60 * 4);

    assert!(store.remove(handle));
    assert!(!store.remove(handle));
    assert!(
        store
            .render(handle, 80, 60, 0.0, 0.0, 1.0, None, RenderBudget::default())
            .is_err()
    );
}
