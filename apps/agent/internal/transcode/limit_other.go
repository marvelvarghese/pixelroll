//go:build !linux

package transcode

import "os/exec"

// start runs the program. This system has no way to limit a program that was
// started already; the limits on time and on the picture's size hold here too.
func start(cmd *exec.Cmd, _, _ int64) error { return cmd.Run() }
