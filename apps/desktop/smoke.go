//go:build smoke

package main

func init() { browserArgs = []string{"--remote-debugging-port=9222"} }
