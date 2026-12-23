package folder

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path"
	"slices"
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
	return rename(rootNames{r}, from, to, replace)
}

// diskNames is what rename does to a disk; a test can have one that takes
// "IMG.JPG" and "img.jpg" for one name, as those of macOS and Windows do.
type diskNames interface {
	link(from, to string) error
	rename(from, to string) error
	remove(name string) error
	there(name string) bool
	// same says whether two names lead to one file. A link is itself, and not what it leads to.
	same(a, b string) bool
	// sameFolder says whether two names lead to one folder, through links too.
	sameFolder(a, b string) (bool, error)
	// list is the names in a folder as they are written there.
	list(dir string) ([]string, error)
	settle(name string)
}

func rename(d diskNames, from, to string, replace bool) error {
	if !replace {
		if d.same(from, to) {
			two, err := twoNames(d, from, to)
			if err != nil {
				return err
			}
			if two {
				// An earlier move was cut off between the two steps below.
				d.settle(to)
				return d.remove(from)
			}
			// One name in two spellings: only the spelling changes.
			err = d.rename(from, to)
			d.settle(to)
			return err
		}
		// A second name for the file, made only if nothing has it, and then the first
		// taken away. Disks without second names (FAT) are looked at instead.
		err := d.link(from, to)
		if err == nil {
			// The new name first: never is there a moment without one.
			d.settle(to)
			return d.remove(from)
		}
		if errors.Is(err, fs.ErrExist) || d.there(to) {
			return fs.ErrExist
		}
	}
	if err := d.rename(from, to); err != nil {
		return err
	}
	d.settle(to)
	return nil
}

// twoNames says whether a file that two names lead to has both of them. It has
// not where the disk takes one for the other: removing one would be the end of
// the file. One folder can have two names as well: by a link, by a mount, or by
// its case. How many names a file has in all does not tell, since people make
// some of their own. What cannot be looked at is an error, and nothing is removed.
func twoNames(d diskNames, a, b string) (bool, error) {
	one, err := d.sameFolder(path.Dir(a), path.Dir(b))
	if err != nil {
		return false, err
	}
	if !one {
		return true, nil
	}
	if path.Base(a) == path.Base(b) {
		return false, nil
	}
	all, err := d.list(path.Dir(a))
	if err != nil {
		return false, err
	}
	return slices.Contains(all, path.Base(a)) && slices.Contains(all, path.Base(b)), nil
}

type rootNames struct{ r *os.Root }

func (d rootNames) link(from, to string) error   { return inside(d.r.Link(from, to)) }
func (d rootNames) rename(from, to string) error { return inside(d.r.Rename(from, to)) }
func (d rootNames) remove(name string) error     { return inside(d.r.Remove(name)) }

func (d rootNames) there(name string) bool {
	_, err := d.r.Lstat(name)
	return err == nil
}

func (d rootNames) same(a, b string) bool {
	x, err := d.r.Lstat(a)
	y, err2 := d.r.Lstat(b)
	// Some disks (ReFS, some network ones) give two files one number, and a name is
	// removed on this word: one file has one size and one time, too.
	return err == nil && err2 == nil && os.SameFile(x, y) && x.Size() == y.Size() && x.ModTime().Equal(y.ModTime())
}

func (d rootNames) sameFolder(a, b string) (bool, error) {
	x, err := d.r.Stat(a)
	if err != nil {
		return false, inside(err)
	}
	y, err := d.r.Stat(b)
	if err != nil {
		return false, inside(err)
	}
	return os.SameFile(x, y), nil
}

func (d rootNames) list(dir string) ([]string, error) {
	f, err := d.r.Open(dir)
	if err != nil {
		return nil, inside(err)
	}
	defer f.Close()
	return f.Readdirnames(-1)
}

// settle makes a name survive a power cut too; not every system can.
func (d rootNames) settle(name string) {
	if f, err := d.r.Open(path.Dir(name)); err == nil {
		_ = f.Sync()
		f.Close()
	}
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
