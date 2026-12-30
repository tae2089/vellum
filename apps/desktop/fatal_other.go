//go:build !windows

package main

// showFatal does nothing more here: the error is already in the system log.
func showFatal(error) {}
