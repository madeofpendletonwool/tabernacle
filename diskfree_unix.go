//go:build linux || darwin || freebsd || openbsd || netbsd

package main

import "syscall"

// diskFree is the space available to this process on dir's filesystem.
func diskFree(dir string) (uint64, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(dir, &st); err != nil {
		return 0, err
	}
	return uint64(st.Bavail) * uint64(st.Bsize), nil
}
