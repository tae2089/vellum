// Unified Emscripten C++ entry point linking:
//   1. PDFium (libpdfium.a) for high-fidelity PDF rendering, CJK fonts, text, outline, forms, redaction
//   2. Rust core (libvellum_wasm.a) for unified Annotation IR, XFDF/JSON, command state
// Compiled with Emscripten pthreads (-pthread -sSHARED_MEMORY=1) into a single WASM module.

#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_set>
#include <vector>

#include <emscripten/emscripten.h>
#include "fpdfview.h"
#include "fpdf_doc.h"

extern "C" {
char* vellum_rs_version();
void vellum_rs_free_string(char* ptr);
void* vellum_rs_store_create();
void vellum_rs_store_destroy(void* store);
char* vellum_rs_store_add_json(void* store, const char* json_ptr);
char* vellum_rs_store_export_json(const void* store);
char* vellum_rs_store_export_xfdf(const void* store);
}

namespace {

std::mutex g_pdfium_mutex;
bool g_pdfium_initialized = false;

struct DocSession {
    std::vector<uint8_t> pdf_bytes;
    FPDF_DOCUMENT doc = nullptr;
    void* annot_store = nullptr;
};

void ensure_pdfium_initialized() {
    if (!g_pdfium_initialized) {
        FPDF_LIBRARY_CONFIG config;
        std::memset(&config, 0, sizeof(config));
        config.version = 2;
        FPDF_InitLibraryWithConfig(&config);
        g_pdfium_initialized = true;
    }
}

std::string utf16_to_utf8(const std::vector<unsigned short>& buf) {
    std::string out;
    for (unsigned short ch : buf) {
        if (ch == 0) break;
        if (ch < 0x80) {
            out.push_back(static_cast<char>(ch));
        } else if (ch < 0x800) {
            out.push_back(static_cast<char>(0xC0 | (ch >> 6)));
            out.push_back(static_cast<char>(0x80 | (ch & 0x3F)));
        } else {
            out.push_back(static_cast<char>(0xE0 | (ch >> 12)));
            out.push_back(static_cast<char>(0x80 | ((ch >> 6) & 0x3F)));
            out.push_back(static_cast<char>(0x80 | (ch & 0x3F)));
        }
    }
    return out;
}

std::string escape_json(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 8);
    for (char c : s) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default: out.push_back(c); break;
        }
    }
    return out;
}

constexpr int MAX_OUTLINE_DEPTH = 64;
constexpr size_t MAX_OUTLINE_NODES = 5000;

void collect_bookmarks_json(
    FPDF_DOCUMENT doc,
    FPDF_BOOKMARK bm,
    std::string& out,
    std::unordered_set<FPDF_BOOKMARK>& visited,
    int depth,
    size_t& count
) {
    out.push_back('[');
    if (depth >= MAX_OUTLINE_DEPTH || count >= MAX_OUTLINE_NODES) {
        out.push_back(']');
        return;
    }
    bool first = true;
    while (bm && count < MAX_OUTLINE_NODES) {
        if (!visited.insert(bm).second) {
            break;
        }
        ++count;
        if (!first) out.push_back(',');
        first = false;

        unsigned long len = FPDFBookmark_GetTitle(bm, nullptr, 0);
        std::vector<unsigned short> title_buf((len / 2) + 1, 0);
        if (len > 0) {
            FPDFBookmark_GetTitle(bm, title_buf.data(), len);
        }
        std::string title = utf16_to_utf8(title_buf);

        FPDF_DEST dest = FPDFBookmark_GetDest(doc, bm);
        int page_index = dest ? FPDFDest_GetDestPageIndex(doc, dest) : -1;

        out += "{\"title\":\"" + escape_json(title) + "\",\"pageIndex\":";
        if (page_index >= 0) {
            out += std::to_string(page_index);
        } else {
            out += "null";
        }
        out += ",\"children\":";
        FPDF_BOOKMARK child = FPDFBookmark_GetFirstChild(doc, bm);
        if (child && visited.find(child) == visited.end()) {
            collect_bookmarks_json(doc, child, out, visited, depth + 1, count);
        } else {
            out += "[]";
        }
        out.push_back('}');

        bm = FPDFBookmark_GetNextSibling(doc, bm);
    }
    out.push_back(']');
}

}  // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE
const char* vellum_engine_version() {
    static std::string cached;
    if (cached.empty()) {
        char* rs_ver = vellum_rs_version();
        if (rs_ver) {
            cached = std::string(rs_ver) + "+pdfium-wasm";
            vellum_rs_free_string(rs_ver);
        } else {
            cached = "0.1.0+pdfium-wasm";
        }
    }
    return cached.c_str();
}

EMSCRIPTEN_KEEPALIVE
void* vellum_open_pdf(const uint8_t* data, int length, const char* password) {
    std::lock_guard<std::mutex> lock(g_pdfium_mutex);
    ensure_pdfium_initialized();

    auto* session = new DocSession();
    session->pdf_bytes.assign(data, data + length);
    session->doc = FPDF_LoadMemDocument(
        session->pdf_bytes.data(),
        static_cast<int>(session->pdf_bytes.size()),
        password && password[0] != '\0' ? password : nullptr
    );
    if (!session->doc) {
        delete session;
        return nullptr;
    }
    session->annot_store = vellum_rs_store_create();
    return session;
}

EMSCRIPTEN_KEEPALIVE
void vellum_close_pdf(void* handle) {
    if (!handle) return;
    std::lock_guard<std::mutex> lock(g_pdfium_mutex);
    auto* session = static_cast<DocSession*>(handle);
    if (session->doc) {
        FPDF_CloseDocument(session->doc);
    }
    if (session->annot_store) {
        vellum_rs_store_destroy(session->annot_store);
    }
    delete session;
}

EMSCRIPTEN_KEEPALIVE
int vellum_get_page_count(void* handle) {
    if (!handle) return 0;
    std::lock_guard<std::mutex> lock(g_pdfium_mutex);
    auto* session = static_cast<DocSession*>(handle);
    return FPDF_GetPageCount(session->doc);
}

EMSCRIPTEN_KEEPALIVE
int vellum_get_page_size(void* handle, int page_index, float* out_width, float* out_height) {
    if (!handle || !out_width || !out_height) return 0;
    std::lock_guard<std::mutex> lock(g_pdfium_mutex);
    auto* session = static_cast<DocSession*>(handle);
    double w = 0.0, h = 0.0;
    if (!FPDF_GetPageSizeByIndex(session->doc, page_index, &w, &h)) {
        return 0;
    }
    *out_width = static_cast<float>(w);
    *out_height = static_cast<float>(h);
    return 1;
}

/// Renders a PDF page into caller-provided RGBA8888 buffer (width * height * 4 bytes).
EMSCRIPTEN_KEEPALIVE
int vellum_render_page(
    void* handle,
    int page_index,
    int width,
    int height,
    int rotation_quarter_turns,
    uint8_t* rgba_out
) {
    if (!handle || !rgba_out || width <= 0 || height <= 0) return 0;
    std::lock_guard<std::mutex> lock(g_pdfium_mutex);
    auto* session = static_cast<DocSession*>(handle);

    FPDF_PAGE page = FPDF_LoadPage(session->doc, page_index);
    if (!page) return 0;

    // PDFium renders BGRA into FPDFBitmap_BGRA; we convert to RGBA for Canvas ImageData.
    FPDF_BITMAP bitmap = FPDFBitmap_CreateEx(
        width, height, FPDFBitmap_BGRA, rgba_out, width * 4
    );
    if (!bitmap) {
        FPDF_ClosePage(page);
        return 0;
    }

    FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xFFFFFFFF);
    FPDF_RenderPageBitmap(
        bitmap,
        page,
        0,
        0,
        width,
        height,
        rotation_quarter_turns & 3,
        FPDF_ANNOT | FPDF_LCD_TEXT
    );
    FPDFBitmap_Destroy(bitmap);
    FPDF_ClosePage(page);

    // Swizzle BGRA -> RGBA in place
    const size_t pixel_count = static_cast<size_t>(width) * static_cast<size_t>(height);
    for (size_t i = 0; i < pixel_count; ++i) {
        uint8_t* p = rgba_out + (i * 4);
        uint8_t b = p[0];
        p[0] = p[2];
        p[2] = b;
    }
    return 1;
}

EMSCRIPTEN_KEEPALIVE
char* vellum_get_outline_json(void* handle) {
    if (!handle) return nullptr;
    std::lock_guard<std::mutex> lock(g_pdfium_mutex);
    auto* session = static_cast<DocSession*>(handle);
    std::string json;
    FPDF_BOOKMARK root = FPDFBookmark_GetFirstChild(session->doc, nullptr);
    if (root) {
        std::unordered_set<FPDF_BOOKMARK> visited;
        size_t count = 0;
        collect_bookmarks_json(session->doc, root, json, visited, 0, count);
    } else {
        json = "[]";
    }
    char* res = static_cast<char*>(std::malloc(json.size() + 1));
    if (res) {
        std::memcpy(res, json.c_str(), json.size() + 1);
    }
    return res;
}

EMSCRIPTEN_KEEPALIVE
char* vellum_export_xfdf(void* handle) {
    if (!handle) return nullptr;
    std::lock_guard<std::mutex> lock(g_pdfium_mutex);
    auto* session = static_cast<DocSession*>(handle);
    return vellum_rs_store_export_xfdf(session->annot_store);
}

EMSCRIPTEN_KEEPALIVE
void vellum_free_buffer(void* ptr) {
    std::free(ptr);
}

}  // extern "C"
