package folder

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path"
	"strings"
	"sync"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/channel"
)

// local is a directory of this machine. os.Root keeps every access inside it:
// the system resolves each step from the directory's handle, so neither ".."
// nor a link leads out, even one that is put there meanwhile.
type local struct {
	dir  string
	mu   sync.Mutex
	root *os.Root
}

func newLocal(dir string) *local { return &local{dir: dir} }

func (l *local) open() (*os.Root, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.root != nil {
		// A disk that was unplugged and plugged in again is another one under the same name.
		held, err := l.root.Stat(".")
		now, err2 := os.Stat(l.dir)
		if err == nil && err2 == nil && os.SameFile(held, now) {
			return l.root, nil
		}
		l.root.Close()
		l.root = nil
	}
	r, err := os.OpenRoot(l.dir)
	if err != nil {
		return nil, away(err)
	}
	l.root = r
	return r, nil
}

// away is the folder itself missing, which is not a file that is missing.
func away(err error) error {
	return channel.Fail(channel.Unavailable, "the folder cannot be opened there now: "+kindOf(err))
}

func kindOf(err error) string {
	switch {
	case os.IsNotExist(err):
		return "it is not there"
	case os.IsPermission(err):
		return "the agent's user may not"
	}
	return "it does not answer"
}

// inside names os.Root's own refusal, which has no error value of its own.
func inside(err error) error {
	if err != nil && strings.Contains(err.Error(), "path escapes") {
		return ErrLink
	}
	return err
}

func entry(st fs.FileInfo) Entry {
	return Entry{Name: st.Name(), Size: st.Size(), Modified: st.ModTime(), Dir: st.IsDir()}
}

func (l *local) Stat(_ context.Context, name string) (Entry, error) {
	r, err := l.open()
	if err != nil {
		return Entry{}, err
	}
	st, err := r.Stat(name)
	if err != nil {
		return Entry{}, inside(err)
	}
	if !st.IsDir() && !st.Mode().IsRegular() {
		return Entry{}, channel.Fail(channel.Refused, "that is not an ordinary file")
	}
	return entry(st), nil
}

func (l *local) List(_ context.Context, dir string) ([]Entry, error) {
	r, err := l.open()
	if err != nil {
		return nil, err
	}
	d, err := r.Open(dir)
	if err != nil {
		return nil, inside(err)
	}
	defer d.Close()
	items, err := d.ReadDir(-1)
	if err != nil {
		return nil, err
	}
	out := make([]Entry, 0, len(items))
	for _, it := range items {
		// Links are left out: a listing must not go round in circles.
		if !it.IsDir() && !it.Type().IsRegular() {
			continue
		}
		st, err := it.Info()
		if err != nil {
			// Gone since the listing began.
			continue
		}
		out = append(out, entry(st))
	}
	return out, nil
}

func (l *local) Open(ctx context.Context, name string) (File, error) {
	// A pipe or a device would block, or worse, when opened.
	if _, err := l.Stat(ctx, name); err != nil {
		return nil, err
	}
	r, err := l.open()
	if err != nil {
		return nil, err
	}
	f, err := r.Open(name)
	return f, inside(err)
}

func (l *local) OpenPart(_ context.Context, name string) (File, error) {
	r, err := l.open()
	if err != nil {
		return nil, err
	}
	if dir := path.Dir(name); dir != "." {
		if err := r.MkdirAll(dir, 0o755); err != nil {
			return nil, inside(err)
		}
	}
	f, err := r.OpenFile(name, os.O_RDWR|os.O_CREATE, 0o644)
	return f, inside(err)
}

func (l *local) Rename(_ context.Context, from, to string, replace bool) error {
	r, err := l.open()
	if err != nil {
		return err
	}
	if dir := path.Dir(to); dir != "." {
		if err := r.MkdirAll(dir, 0o755); err != nil {
			return inside(err)
		}
	}
	if !replace {
		// A second name for the file, made only if nothing has it, and then the first
		// taken away. Disks without second names (FAT) are looked at instead.
		err := r.Link(from, to)
		if errors.Is(err, fs.ErrExist) && twoNames(r, from, to) {
			// It was cut off between the two.
			err = nil
		}
		if err == nil {
			// The new name first: never is there a moment without one.
			settle(r, to)
			return inside(r.Remove(from))
		}
		if errors.Is(err, fs.ErrExist) {
			return fs.ErrExist
		}
		if _, err := r.Lstat(to); err == nil {
			return fs.ErrExist
		}
	}
	if err := r.Rename(from, to); err != nil {
		return inside(err)
	}
	settle(r, to)
	return nil
}

// settle makes a name survive a power cut too; not every system can.
func settle(r *os.Root, name string) {
	if d, err := r.Open(path.Dir(name)); err == nil {
		_ = d.Sync()
		d.Close()
	}
}

func twoNames(r *os.Root, a, b string) bool {
	x, err := r.Lstat(a)
	y, err2 := r.Lstat(b)
	return err == nil && err2 == nil && os.SameFile(x, y)
}

func (l *local) Remove(_ context.Context, name string) error {
	r, err := l.open()
	if err != nil {
		return err
	}
	return inside(r.Remove(name))
}

func (l *local) Space(context.Context) (*Space, error) { return diskSpace(l.dir) }

func (l *local) Close() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.root != nil {
		l.root.Close()
		l.root = nil
	}
	return nil
}
