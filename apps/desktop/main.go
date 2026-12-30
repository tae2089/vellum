// Vellum for macOS: the viewer in a native window.
package main

import (
	"embed"
	"io/fs"
	"log"

	"github.com/wailsapp/wails/v3/pkg/application"
)

//go:embed all:dist
var bundle embed.FS

type macDesktop struct{ app *application.App }

func (m *macDesktop) chooseSavePath(name string) (string, error) {
	dialog := m.app.Dialog.SaveFile().SetFilename(name).CanCreateDirectories(true)
	if window := m.app.Window.Current(); window != nil {
		dialog.AttachToWindow(window)
	}
	return dialog.PromptForSingleSelection()
}

func (m *macDesktop) openLink(url string) error { return m.app.Browser.OpenURL(url) }

func (m *macDesktop) saveFailed(err error) {
	m.app.Dialog.Error().SetTitle("Vellum").SetMessage(err.Error()).Show()
}

func main() {
	pages, err := fs.Sub(bundle, "dist")
	if err != nil {
		log.Fatal(err)
	}
	mac := &macDesktop{}
	app := application.New(application.Options{
		Name:        "Vellum",
		Description: "Document viewer",
		Assets: application.AssetOptions{
			Handler:    application.AssetFileServerFS(pages),
			Middleware: nativeMiddleware(mac),
		},
		Mac: application.MacOptions{ApplicationShouldTerminateAfterLastWindowClosed: true},
	})
	mac.app = app
	app.Menu.Set(application.DefaultApplicationMenu())
	app.Window.NewWithOptions(application.WebviewWindowOptions{
		// The viewer needs 480 points; the rest is the title bar.
		Title: "Vellum", Width: 1280, Height: 860, MinWidth: 480, MinHeight: 520, URL: "/",
	})
	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
