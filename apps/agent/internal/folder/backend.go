// Package folder gives PixelRoll the files of the folders the user named, and
// nothing outside them: on this machine, on an SMB share, or behind SFTP.
package folder

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"path"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/hirochachacha/go-smb2"
	"github.com/pkg/sftp"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/channel"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

// Entry is a file or a folder in a folder.
type Entry struct {
	Name     string
	Size     int64
	Modified time.Time
	Dir      bool
}

// File is an open file of a backend.
type File interface {
	io.ReaderAt
	io.WriterAt
	io.Closer
	Truncate(size int64) error
	// Sync returns once the bytes would survive a power cut, where the storage can say so.
	Sync() error
}

// Space is how much there is and how much of it is free.
type Space struct{ Total, Free int64 }

// Backend is one kind of storage. Names are relative to the folder, with
// slashes, already checked by cleanName; "." is the folder itself. No method
// follows a link that leaves the folder. Errors for what is not there match
// fs.ErrNotExist.
type Backend interface {
	Stat(ctx context.Context, name string) (Entry, error)
	List(ctx context.Context, dir string) ([]Entry, error)
	Open(ctx context.Context, name string) (File, error)
	// OpenPart opens a file for writing, making it and its folders if need be.
	OpenPart(ctx context.Context, name string) (File, error)
	// Rename gives a file another name. With replace it may take the place of a
	// file; without, a file of that name makes it fail with fs.ErrExist.
	//
	// Rename and Remove do not begin once ctx has ended, but when they have begun they
	// return only after it is known what came of them: called off half way, one could
	// still take effect after somebody wrote to the same name again.
	Rename(ctx context.Context, from, to string, replace bool) error
	Remove(ctx context.Context, name string) error
	Space(ctx context.Context) (*Space, error)
	Close() error
}

// ErrLink is given for a name that leads through a link out of the folder.
var ErrLink = channel.Fail(channel.Refused, "that leads out of the folder")

// Open makes the backend for a folder. Nothing is connected until it is used.
func Open(f config.Folder) (Backend, error) {
	switch f.Kind {
	case config.Local:
		return newLocal(f.Path), nil
	case config.SMB:
		return newSMB(f), nil
	case config.SFTP:
		return newSFTP(f)
	}
	return nil, errors.New("unknown kind of folder")
}

const (
	partSuffix = ".pxr-part"
	oldSuffix  = ".pxr-old"
	// Marker is a file in the folder itself: while it cannot be found, the disk
	// or share that belongs there is not there.
	Marker = ".pixelroll-folder"
)

// What NAS systems and desktops keep beside people's files.
var notTheirs = map[string]bool{"@eadir": true, "#recycle": true, "@recycle": true, "$recycle.bin": true, "system volume information": true, ".trashes": true, ".ds_store": true, "thumbs.db": true, "lost+found": true}

func hidden(base string) bool {
	return strings.HasSuffix(base, partSuffix) || strings.HasSuffix(base, oldSuffix) || base == Marker || notTheirs[strings.ToLower(base)]
}

// usable says whether a name can be used, here and by PixelRoll.
func usable(name string, windows bool) bool {
	if name == "" || len(name) > 3072 || !utf8.ValidString(name) || strings.HasPrefix(name, "/") {
		return false
	}
	for _, r := range name {
		if r < 32 || r == 127 || (windows && strings.ContainsRune(`\:*?"<>|`, r)) {
			return false
		}
	}
	for _, s := range strings.Split(name, "/") {
		if s == "" || s == "." || s == ".." || len(s) > 255 || (windows && strings.TrimRight(s, ". ") != s) {
			return false
		}
	}
	return true
}

// cleanName checks a name that PixelRoll sent. Files of the agent's own are not to be asked for.
func cleanName(name string, windows bool) (string, error) {
	if !usable(name, windows) {
		return "", channel.Fail(channel.Invalid, "a file cannot have that name there")
	}
	for _, s := range strings.Split(name, "/") {
		if hidden(s) {
			return "", channel.Fail(channel.Refused, "that name is not for PixelRoll")
		}
	}
	return name, nil
}

func windowsNames(kind string) bool {
	return kind == config.SMB || (kind == config.Local && runtime.GOOS == "windows")
}

func parentOf(name string) string { return path.Dir(name) }

// broken says whether an error is about the connection and not about the file.
func broken(err error) bool {
	if err == nil || errors.Is(err, fs.ErrNotExist) || errors.Is(err, fs.ErrPermission) || errors.Is(err, fs.ErrExist) {
		return false
	}
	// The server answered, so the connection works.
	var ours *channel.Error
	var ssh *sftp.StatusError
	var smb *smb2.ResponseError
	return !errors.As(err, &ours) && !errors.As(err, &ssh) && !errors.As(err, &smb) && !noSpace(err)
}

// NoSpace says whether an error means that a disk is full.
func NoSpace(err error) bool { return err != nil && noSpace(err) }

// outward turns an error into what PixelRoll is told.
func outward(err error) error {
	var e *channel.Error
	switch {
	case err == nil || errors.As(err, &e):
		return err
	case errors.Is(err, fs.ErrNotExist), errors.Is(err, syscall.ENOTDIR):
		return channel.Fail(channel.NotFound, "there is no such file")
	case errors.Is(err, fs.ErrExist):
		return channel.Fail(channel.Conflict, "there is another file of that name")
	case noSpace(err):
		return channel.Fail(channel.Quota, "the disk is full")
	case errors.Is(err, fs.ErrPermission), errors.Is(err, syscall.EROFS):
		return channel.Fail(channel.Refused, "the agent's user may not do that in this folder")
	}
	return err
}

// FreeSpace is how much room there is on the disk that a directory of this machine is on.
func FreeSpace(dir string) (int64, error) {
	s, err := diskSpace(dir)
	if err != nil {
		return 0, err
	}
	return s.Free, nil
}
