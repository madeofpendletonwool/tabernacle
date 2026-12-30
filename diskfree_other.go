//go:build !(linux || darwin || freebsd || openbsd || netbsd)

package main

import "errors"

// diskFree isn't known here, so backups skip the free-space check.
func diskFree(string) (uint64, error) { return 0, errors.New("free space unknown on this platform") }
