package folder

import (
	"errors"
	"strings"

	"golang.org/x/sys/windows"
)

func diskSpace(path string) (*Space, error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	var free, total, all uint64
	if err := windows.GetDiskFreeSpaceEx(p, &free, &total, &all); err != nil {
		return nil, err
	}
	return &Space{Total: int64(total), Free: int64(free)}, nil
}

func noSpace(err error) bool {
	return errors.Is(err, windows.ERROR_DISK_FULL) || errors.Is(err, windows.ERROR_HANDLE_DISK_FULL) || diskFull(err)
}

func diskFull(err error) bool {
	s := strings.ToLower(err.Error())
	return strings.Contains(s, "no space") || strings.Contains(s, "not enough disk space") || strings.Contains(s, "disk is full") || strings.Contains(s, "quota")
}
