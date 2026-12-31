package main

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

type fakeDesktop struct {
	path   string
	err    error
	asked  string
	opened string
	failed error
}

func (f *fakeDesktop) chooseSavePath(name string) (string, error) {
	f.asked = name
	return f.path, f.err
}
func (f *fakeDesktop) openLink(url string) error { f.opened = url; return nil }
func (f *fakeDesktop) saveFailed(err error)      { f.failed = err }

func request(t *testing.T, d desktop, method, target, body string) *httptest.ResponseRecorder {
	t.Helper()
	next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTeapot) })
	res := httptest.NewRecorder()
	nativeMiddleware(d)(next).ServeHTTP(res, httptest.NewRequest(method, target, strings.NewReader(body)))
	return res
}

func TestSaveReplacesTheChosenFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "보고서.pdf")
	if err := os.WriteFile(path, []byte("an older, longer version"), 0o640); err != nil {
		t.Fatal(err)
	}
	d := &fakeDesktop{path: path}
	res := request(t, d, "POST", "/native/save?name=%EB%B3%B4%EA%B3%A0%EC%84%9C.pdf", "%PDF-new")
	got, _ := os.ReadFile(path)
	info, _ := os.Stat(path)
	if res.Code != http.StatusNoContent || string(got) != "%PDF-new" || d.asked != "보고서.pdf" {
		t.Fatalf("code=%d content=%q asked=%q", res.Code, got, d.asked)
	}
	// Windows has no such permissions to keep.
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o640 {
		t.Fatalf("permissions changed to %v", info.Mode().Perm())
	}
}

func TestSaveSuggestsOnlyAFileName(t *testing.T) {
	d := &fakeDesktop{}
	request(t, d, "POST", "/native/save?name=..%2F..%2Fetc%2Fhosts", "x")
	if d.asked != "hosts" {
		t.Fatalf("asked for %q", d.asked)
	}
}

func TestCancelledSaveWritesNothing(t *testing.T) {
	d := &fakeDesktop{path: ""}
	if res := request(t, d, "POST", "/native/save?name=a.pdf", "x"); res.Code != http.StatusNoContent || d.failed != nil {
		t.Fatalf("code=%d failed=%v", res.Code, d.failed)
	}
}

// Windows reports a closed save dialog as an error; macOS returns no path.
func TestDialogCancelIsNotAFailure(t *testing.T) {
	if path, err := unlessCancelled("", errors.New("cancelled by user")); path != "" || err != nil {
		t.Fatalf("path=%q err=%v", path, err)
	}
	broken := errors.New("no dialog")
	if _, err := unlessCancelled("", broken); err != broken {
		t.Fatalf("a real error was hidden: %v", err)
	}
	if path, err := unlessCancelled("a.pdf", nil); path != "a.pdf" || err != nil {
		t.Fatalf("path=%q err=%v", path, err)
	}
}

func TestFailedSaveTellsTheUserAndKeepsNoPartialFile(t *testing.T) {
	d := &fakeDesktop{path: filepath.Join(t.TempDir(), "missing", "a.pdf")}
	if res := request(t, d, "POST", "/native/save?name=a.pdf", "x"); res.Code != http.StatusInternalServerError || d.failed == nil {
		t.Fatalf("code=%d failed=%v", res.Code, d.failed)
	}
	d = &fakeDesktop{err: errors.New("no panel")}
	if request(t, d, "POST", "/native/save?name=a.pdf", "x"); d.failed == nil {
		t.Fatal("a save panel error was hidden")
	}
}

func TestOnlyWebAndMailLinksLeaveTheApp(t *testing.T) {
	for link, allowed := range map[string]bool{
		"https://example.com/a?b=c": true, "http://example.com": true, "mailto:a@example.com": true,
		"file:///etc/hosts": false, "javascript:alert(1)": false, "x-apple.systempreferences:": false, "": false, "https://": false,
	} {
		d := &fakeDesktop{}
		request(t, d, "POST", "/native/open-link", link)
		if (d.opened == link && link != "") != allowed {
			t.Errorf("%q: opened %q", link, d.opened)
		}
	}
}

func TestNativePathsNeedPost(t *testing.T) {
	d := &fakeDesktop{}
	if res := request(t, d, "GET", "/native/save?name=a", ""); res.Code != http.StatusMethodNotAllowed || d.asked != "" {
		t.Fatalf("code=%d", res.Code)
	}
}

func TestPagesAreIsolatedAndRestricted(t *testing.T) {
	res := request(t, &fakeDesktop{}, "GET", "/index.html", "")
	if res.Code != http.StatusTeapot {
		t.Fatalf("code=%d", res.Code)
	}
	for _, name := range []string{"Cross-Origin-Opener-Policy", "Cross-Origin-Embedder-Policy", "Content-Security-Policy"} {
		if res.Header().Get(name) == "" {
			t.Errorf("missing %s", name)
		}
	}
}
