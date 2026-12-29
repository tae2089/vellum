// biome-ignore-start lint/style/useNamingConvention: External PDFium & Rust Emscripten C ABI symbols
export interface PdfiumModule {
  _malloc(size: number): number;
  _free(ptr: number): void;
  _FPDF_InitLibrary(): void;
  _FPDF_SetSystemFontInfo?(ptr: number): void;
  _FPDF_AddInstalledFont?(mapper: number, face: number, charset: number): void;
  _FPDF_LoadMemDocument(dataPtr: number, length: number, passwordPtr: number): number;
  _FPDF_GetLastError(): number;
  _FPDF_CloseDocument(doc: number): void;
  _FPDF_GetPageCount(doc: number): number;
  _FPDF_GetPageSizeByIndex(doc: number, pageIndex: number, outW: number, outH: number): number;
  _FPDF_LoadPage(doc: number, pageIndex: number): number;
  _FPDF_ClosePage(page: number): void;
  _FPDFBitmap_CreateEx(
    width: number,
    height: number,
    format: number,
    firstScan: number,
    stride: number,
  ): number;
  _FPDFBitmap_FillRect(
    bitmap: number,
    left: number,
    top: number,
    width: number,
    height: number,
    color: number,
  ): void;
  _FPDFBitmap_Destroy(bitmap: number): void;
  _FPDF_RenderPageBitmap(
    bitmap: number,
    page: number,
    startX: number,
    startY: number,
    sizeX: number,
    sizeY: number,
    rotate: number,
    flags: number,
  ): void;
  _FPDFBookmark_GetFirstChild(doc: number, bookmark: number): number;
  _FPDFBookmark_GetNextSibling(doc: number, bookmark: number): number;
  _FPDFBookmark_GetTitle(bookmark: number, buffer: number, bufLen: number): number;
  _FPDFBookmark_GetDest(doc: number, bookmark: number): number;
  _FPDFDest_GetView?(dest: number, count: number, params: number): number;
  _FPDFDest_GetLocationInPage?(
    dest: number,
    hasX: number,
    hasY: number,
    hasZoom: number,
    x: number,
    y: number,
    zoom: number,
  ): number;
  _FPDFDest_GetDestPageIndex(doc: number, dest: number): number;
  _FPDFText_LoadPage(page: number): number;
  _FPDFText_ClosePage(textPage: number): void;
  _FPDFText_CountChars(textPage: number): number;
  _FPDFText_GetUnicode(textPage: number, index: number): number;
  _FPDFText_GetText?(
    textPage: number,
    startIndex: number,
    count: number,
    resultPtr: number,
  ): number;
  _FPDFText_GetFontSize(textPage: number, index: number): number;
  _FPDFText_GetCharBox(
    textPage: number,
    index: number,
    left: number,
    right: number,
    bottom: number,
    top: number,
  ): number;
  _FPDFText_FindStart(
    textPage: number,
    findWhat: number,
    flags: number,
    startIndex: number,
  ): number;
  _FPDFText_FindNext(findHandle: number): number;
  _FPDFText_FindClose(findHandle: number): void;
  _FPDFText_GetSchResultIndex(findHandle: number): number;
  _FPDFText_GetSchCount(findHandle: number): number;
  _FPDFText_CountRects(textPage: number, startIndex: number, count: number): number;
  _FPDFText_GetRect(
    textPage: number,
    rectIndex: number,
    left: number,
    top: number,
    right: number,
    bottom: number,
  ): number;
  _FPDFPage_Delete(doc: number, pageIndex: number): void;
  _FPDFPage_GetRotation(page: number): number;
  _FPDFText_GetCharAngle?(textPage: number, index: number): number;
  _FPDFText_GetCharOrigin?(textPage: number, index: number, x: number, y: number): number;
  _FPDFPage_SetRotation(page: number, rotate: number): void;
  _FPDF_MovePages(
    doc: number,
    pageIndicesPtr: number,
    count: number,
    destPageIndex: number,
  ): number;
  _FPDF_ImportPages(destDoc: number, srcDoc: number, pageRangePtr: number, index: number): number;
  _FPDF_ImportPagesByIndex(
    destDoc: number,
    srcDoc: number,
    pageIndicesPtr: number,
    length: number,
    index: number,
  ): number;
  _FPDFLink_Enumerate(page: number, startPosPtr: number, linkAnnotPtr: number): number;
  _FPDFLink_GetAnnotRect(linkAnnot: number, rectPtr: number): number;
  _FPDFLink_GetDest(doc: number, link: number): number;
  _FPDFLink_GetAction(link: number): number;
  _FPDFAction_GetType(action: number): number;
  _FPDFAction_GetDest(doc: number, action: number): number;
  _FPDFAction_GetURIPath(doc: number, action: number, bufferPtr: number, bufLen: number): number;
  _FPDFPageObj_GetType(obj: number): number;
  _FPDFPageObj_GetMatrix?(obj: number, matrixPtr: number): number;
  _FPDFPageObj_SetMatrix?(obj: number, matrixPtr: number): number;
  _FPDFPageObj_Transform?(
    obj: number,
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
  ): void;
  _FPDFFormObj_CountObjects(formObj: number): number;
  _FPDFFormObj_GetObject(formObj: number, index: number): number;
  _FPDFFormObj_RemoveObject(formObj: number, pageObj: number): number;
  _FPDFPageObj_GetClipPath?(obj: number): number;
  _FPDFClipPath_CountPaths?(clipPath: number): number;
  _FPDFPageObj_HasTransparency?(obj: number): number;
  _FPDFPage_InsertObjectAtIndex?(page: number, pageObj: number, index: number): void;
  _FPDF_SaveAsCopy(doc: number, fileWritePtr: number, flags: number): number;
  _FPDFPage_CountObjects(page: number): number;
  _FPDFPage_GetObject(page: number, index: number): number;
  _FPDFPageObj_GetBounds(
    obj: number,
    left: number,
    bottom: number,
    right: number,
    top: number,
  ): number;
  _FPDFPage_RemoveObject(page: number, obj: number): number;
  _FPDFPageObj_Destroy(obj: number): void;
  _FPDFPageObj_CreateNewRect(x: number, y: number, w: number, h: number): number;
  _FPDFPageObj_SetFillColor(obj: number, r: number, g: number, b: number, a: number): number;
  _FPDFPath_SetDrawMode(obj: number, fillmode: number, stroke: number): number;
  _FPDFPage_InsertObject(page: number, obj: number): void;
  _FPDFPage_GenerateContent(page: number): number;
  _FPDF_CreateNewDocument(): number;
  _FPDFDOC_InitFormFillEnvironment(doc: number, formInfoPtr: number): number;
  _FPDFDOC_ExitFormFillEnvironment(formHandle: number): void;
  _FORM_OnAfterLoadPage(page: number, formHandle: number): void;
  _FORM_OnBeforeClosePage(page: number, formHandle: number): void;
  _FPDFPage_GetAnnotCount(page: number): number;
  _FPDFPage_GetAnnot(page: number, index: number): number;
  _FPDFPage_GetAnnotIndex?(page: number, annot: number): number;
  _FPDFPage_RemoveAnnot?(page: number, index: number): number;
  _FPDFPage_CloseAnnot(annot: number): void;
  _FPDFPage_CreateAnnot(page: number, subtype: number): number;
  _FPDFPage_Flatten(page: number, nFlag: number): number;
  _FPDFAnnot_GetSubtype(annot: number): number;
  _FPDFAnnot_GetObjectCount?(annot: number): number;
  _FPDFAnnot_GetObject?(annot: number, index: number): number;
  _FPDFAnnot_GetFlags?(annot: number): number;
  _FPDFAnnot_SetFlags?(annot: number, flags: number): number;
  _FPDFAnnot_HasKey?(annot: number, keyPtr: number): number;
  _FPDFAnnot_GetNumberValue?(annot: number, keyPtr: number, out: number): number;
  _FPDFAnnot_GetStringValue?(annot: number, keyPtr: number, bufPtr: number, bufLen: number): number;
  _FPDFAnnot_GetColor?(
    annot: number,
    type: number,
    rPtr: number,
    gPtr: number,
    bPtr: number,
    aPtr: number,
  ): number;
  _FPDFAnnot_GetBorder?(
    annot: number,
    hRadiusPtr: number,
    vRadiusPtr: number,
    widthPtr: number,
  ): number;
  _FPDFAnnot_GetLinkedAnnot?(annot: number, keyPtr: number): number;
  _FPDFAnnot_CountAttachmentPoints?(annot: number): number;
  _FPDFAnnot_GetAttachmentPoints?(annot: number, quadIndex: number, quadPointsPtr: number): number;
  _FPDFAnnot_GetInkListCount?(annot: number): number;
  _FPDFAnnot_GetInkListPath?(
    annot: number,
    pathIndex: number,
    bufPtr: number,
    length: number,
  ): number;
  _FPDFAnnot_GetVertices?(annot: number, bufPtr: number, length: number): number;
  _FPDFAnnot_GetLine?(annot: number, startPtr: number, endPtr: number): number;
  _FPDFAnnot_GetRect(annot: number, rectPtr: number): number;
  _FPDFAnnot_SetRect(annot: number, rectPtr: number): number;
  _FPDFAnnot_SetBorder?: (
    annot: number,
    horizontal: number,
    vertical: number,
    width: number,
  ) => number;
  _FPDFAnnot_SetColor(
    annot: number,
    type: number,
    r: number,
    g: number,
    b: number,
    a: number,
  ): number;
  _FPDFAnnot_SetStringValue(annot: number, keyPtr: number, valuePtr: number): number;
  _FPDFAnnot_SetAP(annot: number, appearanceMode: number, valuePtr: number): number;
  _FPDFAnnot_AddInkStroke(annot: number, pointsPtr: number, pointCount: number): number;
  _FPDFAnnot_GetFormFieldType(formHandle: number, annot: number): number;
  _FPDFAnnot_GetFormFieldName(
    formHandle: number,
    annot: number,
    bufPtr: number,
    bufLen: number,
  ): number;
  _FPDFAnnot_GetFormFieldValue(
    formHandle: number,
    annot: number,
    bufPtr: number,
    bufLen: number,
  ): number;
  _FPDFAnnot_GetFormFieldFlags(formHandle: number, annot: number): number;
  _FPDFAnnot_IsChecked(formHandle: number, annot: number): number;
  _FPDFAnnot_GetOptionCount(formHandle: number, annot: number): number;
  _FPDFAnnot_GetOptionLabel(
    formHandle: number,
    annot: number,
    index: number,
    bufPtr: number,
    bufLen: number,
  ): number;
  _FPDFAnnot_GetFormFieldExportValue(
    formHandle: number,
    annot: number,
    bufPtr: number,
    bufLen: number,
  ): number;
  addFunction(fn: (...args: number[]) => number, sig: string): number;
  removeFunction(ptr: number): void;
  HEAPU8: Uint8Array;
  HEAP32: Int32Array;
  HEAPF32: Float32Array;
  HEAPF64: Float64Array;
}

export interface VellumCoreModule {
  _malloc(size: number): number;
  _free(ptr: number): void;
  _vellum_rs_version(): number;
  _vellum_rs_free_string(ptr: number): void;
  _vellum_rs_free_bytes?(ptr: number, len: number): void;
  _vellum_rs_encode_jpeg?(
    pixelsPtr: number,
    pixelsLen: number,
    width: number,
    height: number,
    stride: number,
    bpp: number,
    grayscale: number,
    quality: number,
    detail: number,
    outLenPtr: number,
  ): number;
  _vellum_rs_redact_type3_pages_batch?(
    pdfPtr: number,
    pdfLen: number,
    reqJsonPtr: number,
    outMetaJsonPtrPtr: number,
    outPdfLenPtr: number,
  ): number;
  _vellum_rs_scrub_pages_tree_resources?(
    pdfPtr: number,
    pdfLen: number,
    outPdfLenPtr: number,
  ): number;
  _vellum_rs_scrub_and_verify_redacted_pdf?(
    pdfPtr: number,
    pdfLen: number,
    reqJsonPtr: number,
    outReportJsonPtrPtr: number,
    outPdfLenPtr: number,
  ): number;
  _vellum_rs_store_create(): number;
  _vellum_rs_store_destroy(store: number): void;
  _vellum_rs_store_add_json(store: number, jsonPtr: number): number;
  _vellum_rs_store_append_pages?(store: number, jsonPtr: number): number;
  _vellum_rs_store_remove(store: number, idPtr: number): number;
  _vellum_rs_store_update_json(store: number, jsonPtr: number): number;
  _vellum_rs_store_clear(store: number): number;
  _vellum_rs_store_remap_delete_page?(store: number, deletedPageIndex: number): number;
  _vellum_rs_store_remap_move_page?(store: number, fromIndex: number, toIndex: number): number;
  _vellum_rs_store_remap_rotate_page?(
    store: number,
    pageIndex: number,
    deltaDegrees: number,
  ): number;
  _vellum_rs_store_undo(store: number): number;
  _vellum_rs_store_redo(store: number): number;
  _vellum_rs_store_can_undo(store: number): number;
  _vellum_rs_store_can_redo(store: number): number;
  _vellum_rs_store_import_xfdf(store: number, xfdfPtr: number): number;
  _vellum_rs_store_import_xfdf_with_page_sizes?(
    store: number,
    xfdfPtr: number,
    pageSizesJsonPtr: number,
    replace: number,
  ): number;
  _vellum_rs_store_export_json(store: number): number;
  _vellum_rs_store_export_xfdf(store: number): number;
  _vellum_rs_store_export_xfdf_with_page_sizes?(store: number, pageSizesJsonPtr: number): number;
  _vellum_rs_index_create(): number;
  _vellum_rs_index_destroy(index: number): void;
  _vellum_rs_index_clear(index: number): void;
  _vellum_rs_index_set_page(index: number, pageIndex: number, textPtr: number): number;
  _vellum_rs_index_search_json(index: number, queryJsonPtr: number): number;
  _vellum_rs_verify_pdf_signatures(bytesPtr: number, len: number): number;
  _vellum_rs_verify_pdf_signatures_with_options?(
    bytesPtr: number,
    len: number,
    trustedFpsPtr: number,
    nowUtcPtr: number,
  ): number;
  _vellum_rs_validate_pdf_compliance(bytesPtr: number, len: number): number;
  _vellum_rs_analyze_pdf_gc?(bytesPtr: number, len: number): number;
  _vellum_rs_redact_content_stream(streamPtr: number, targetPtr: number): number;
  HEAPU8: Uint8Array;
  UTF8ToString(ptr: number): string;
}

export interface PdfiumModuleConfig {
  wasmBinary?: Uint8Array;
  locateFile: (file: string) => string;
  onRuntimeInitialized: () => void;
  onAbort: (reason: unknown) => void;
}
// biome-ignore-end lint/style/useNamingConvention: External PDFium & Rust Emscripten C ABI symbols
