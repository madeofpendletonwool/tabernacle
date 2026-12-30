package main

import (
	"os"
	"syscall"
)

// syncFile flushes a file to the drive the way SQLite does here (fsync, not
// F_FULLFSYNC, which os.File.Sync uses on macOS and which costs ~10 ms a
// file: too slow for importing tens of thousands of scores).
func syncFile(f *os.File) error { return syscall.Fsync(int(f.Fd())) }
