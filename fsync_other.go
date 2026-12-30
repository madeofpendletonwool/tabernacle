//go:build !darwin

package main

import "os"

// syncFile flushes a file to the drive (see fsync_darwin.go).
func syncFile(f *os.File) error { return f.Sync() }
