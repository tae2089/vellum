package main

import "github.com/wailsapp/wails/v3/pkg/w32"

// showFatal tells the user why the app closes. Without WebView2 there is no
// window to show it in, and a Windows program has no console.
func showFatal(err error) {
	w32.MessageBox(0, "Vellum", err.Error()+
		"\n\nVellum needs the Microsoft Edge WebView2 Runtime:\n"+
		"https://developer.microsoft.com/microsoft-edge/webview2/", w32.MB_OK|w32.MB_ICONERROR)
}
