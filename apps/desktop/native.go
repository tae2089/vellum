package main

import (
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
)

// desktop is what the page may ask the system to do.
type desktop interface {
	// chooseSavePath returns "" when the user cancels.
	chooseSavePath(suggestedName string) (string, error)
	openLink(url string) error
	saveFailed(err error)
}

// Documents are untrusted, so only bundled scripts may run in the window.
const contentSecurityPolicy = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; " +
	"style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; " +
	"connect-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'"

// nativeMiddleware serves the paths used by src/native-bridge.ts and adds the
// headers Vellum asks a host for.
func nativeMiddleware(d desktop) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		mux := http.NewServeMux()
		mux.HandleFunc("/native/save", postOnly(func(w http.ResponseWriter, r *http.Request) { save(d, w, r) }))
		mux.HandleFunc("/native/open-link", postOnly(func(w http.ResponseWriter, r *http.Request) { openLink(d, w, r) }))
		mux.Handle("/", next)
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			h := w.Header()
			h.Set("Cross-Origin-Opener-Policy", "same-origin")
			h.Set("Cross-Origin-Embedder-Policy", "require-corp")
			h.Set("Cross-Origin-Resource-Policy", "same-origin")
			h.Set("Content-Security-Policy", contentSecurityPolicy)
			mux.ServeHTTP(w, r)
		})
	}
}

func postOnly(handle http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "use POST", http.StatusMethodNotAllowed)
			return
		}
		handle(w, r)
	}
}

func save(d desktop, w http.ResponseWriter, r *http.Request) {
	path, err := d.chooseSavePath(filepath.Base(r.URL.Query().Get("name")))
	if err == nil && path != "" {
		err = replaceFile(path, r.Body)
	}
	if err != nil {
		d.saveFailed(err)
		http.Error(w, "could not save", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// unlessCancelled turns the error Windows gives for a closed dialog into the empty
// path macOS gives. Wails keeps that error in an internal package, so only its
// text can be compared.
func unlessCancelled(path string, err error) (string, error) {
	if err != nil && err.Error() == "cancelled by user" {
		return "", nil
	}
	return path, err
}

// replaceFile keeps the old file until the new one is completely written.
func replaceFile(path string, content io.Reader) error {
	mode := os.FileMode(0o644)
	if info, err := os.Stat(path); err == nil {
		mode = info.Mode().Perm()
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".vellum-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = io.Copy(tmp, content)
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = os.Chmod(tmp.Name(), mode)
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

func openLink(d desktop, w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
	link, parseErr := url.Parse(string(raw))
	if err != nil || parseErr != nil || !mayLeaveApp(link) {
		http.Error(w, "unsupported link", http.StatusBadRequest)
		return
	}
	if err := d.openLink(string(raw)); err != nil {
		http.Error(w, "could not open the link", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func mayLeaveApp(link *url.URL) bool {
	switch link.Scheme {
	case "http", "https":
		return link.Host != ""
	case "mailto":
		return link.Opaque != ""
	}
	return false
}
