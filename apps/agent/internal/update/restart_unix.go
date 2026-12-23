//go:build !windows

package update

import (
	"os"
	"syscall"
)

// Restart starts the program anew in this process's place.
func Restart(program string) error { return syscall.Exec(program, os.Args, os.Environ()) }
