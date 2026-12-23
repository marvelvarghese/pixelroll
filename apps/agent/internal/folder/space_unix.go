//go:build !windows

package folder

import (
	"errors"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

func diskSpace(path string) (*Space, error) {
	var s unix.Statfs_t
	if err := unix.Statfs(path, &s); err != nil {
		return nil, err
	}
	return &Space{Total: int64(s.Blocks) * int64(s.Bsize), Free: int64(s.Bavail) * int64(s.Bsize)}, nil
}

func noSpace(err error) bool {
	return errors.Is(err, syscall.ENOSPC) || errors.Is(err, syscall.EDQUOT) || diskFull(err)
}

// diskFull reads what SMB and SFTP servers say.
func diskFull(err error) bool {
	s := strings.ToLower(err.Error())
	return strings.Contains(s, "no space") || strings.Contains(s, "disk full") || strings.Contains(s, "not enough disk space") || strings.Contains(s, "disk is full") || strings.Contains(s, "quota")
}
