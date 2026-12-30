// Vellum for macOS and Windows: the viewer in a native window.
package main

import (
	"embed"
	"errors"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
)

//go:embed all:dist
var bundle embed.FS

type appWindow struct{ app *application.App }

func (a *appWindow) chooseSavePath(name string) (string, error) {
	dialog := a.app.Dialog.SaveFile().SetFilename(name).CanCreateDirectories(true)
	if window := a.app.Window.Current(); window != nil {
		dialog.AttachToWindow(window)
	}
	// Windows adds the file type to a typed name only when the dialog knows it.
	if ext := filepath.Ext(name); ext != "" && runtime.GOOS == "windows" {
		dialog.AddFilter(strings.ToUpper(ext[1:]), "*"+ext)
	}
	return unlessCancelled(dialog.PromptForSingleSelection())
}

func (a *appWindow) openLink(url string) error { return a.app.Browser.OpenURL(url) }

func (a *appWindow) saveFailed(err error) {
	a.app.Dialog.Error().SetTitle("Vellum").SetMessage(err.Error()).Show()
}

// browserArgs is empty except in the build made for windows/smoke.mjs.
var browserArgs []string

// webviewData keeps viewer data in one place. The default follows the name of
// the program file, which changes with each version.
func webviewData() string {
	cache, err := os.UserCacheDir()
	if err != nil {
		return ""
	}
	return filepath.Join(cache, "kr.println.vellum")
}

func reportError(err error) {
	log.Print(err)
	var fatal *application.FatalError
	if errors.As(err, &fatal) {
		showFatal(err)
	}
}

func main() {
	pages, err := fs.Sub(bundle, "dist")
	if err != nil {
		log.Fatal(err)
	}
	window := &appWindow{}
	app := application.New(application.Options{
		Name:        "Vellum",
		Description: "Document viewer",
		Assets: application.AssetOptions{
			Handler:    application.AssetFileServerFS(pages),
			Middleware: nativeMiddleware(window),
		},
		ErrorHandler: reportError,
		Mac:          application.MacOptions{ApplicationShouldTerminateAfterLastWindowClosed: true},
		Windows: application.WindowsOptions{
			WebviewUserDataPath:   webviewData(),
			AdditionalBrowserArgs: browserArgs,
		},
	})
	window.app = app
	// macOS needs a menu for shortcuts such as copy and quit. The Windows web view
	// has its own, and the default menu would only repeat the viewer's toolbar.
	if runtime.GOOS == "darwin" {
		app.Menu.Set(application.DefaultApplicationMenu())
	}
	app.Window.NewWithOptions(application.WebviewWindowOptions{
		// The viewer needs 480 points; the rest is the title bar.
		Title: "Vellum", Width: 1280, Height: 860, MinWidth: 480, MinHeight: 520, URL: "/",
	})
	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
