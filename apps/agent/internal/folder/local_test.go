package folder

import (
	"errors"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

// folding is a disk that ignores case, in memory: each name as it was written,
// and the file it leads to. Folders are part of the names.
type folding map[string]int

func (d folding) entry(name string) (string, bool) {
	for n := range d {
		if strings.EqualFold(n, name) {
			return n, true
		}
	}
	return "", false
}

func (d folding) there(name string) bool { _, ok := d.entry(name); return ok }

func (d folding) same(a, b string) bool {
	x, ok := d.entry(a)
	y, ok2 := d.entry(b)
	return ok && ok2 && d[x] == d[y]
}

func (d folding) sameFolder(a, b string) (bool, error) { return strings.EqualFold(a, b), nil }

func (d folding) link(from, to string) error {
	n, ok := d.entry(from)
	if !ok {
		return fs.ErrNotExist
	}
	if d.there(to) {
		return fs.ErrExist
	}
	d[to] = d[n]
	return nil
}

func (d folding) rename(from, to string) error {
	n, ok := d.entry(from)
	if !ok {
		return fs.ErrNotExist
	}
	file := d[n]
	delete(d, n)
	if old, ok := d.entry(to); ok {
		delete(d, old)
	}
	d[to] = file
	return nil
}

func (d folding) remove(name string) error {
	n, ok := d.entry(name)
	if !ok {
		return fs.ErrNotExist
	}
	delete(d, n)
	return nil
}

func (d folding) list(dir string) (out []string, _ error) {
	for n := range d {
		if strings.EqualFold(path.Dir(n), dir) {
			out = append(out, path.Base(n))
		}
	}
	return out, nil
}

func (d folding) settle(string) {}

func TestRenameOnADiskThatIgnoresCase(t *testing.T) {
	for name, c := range map[string]struct {
		disk     folding
		from, to string
		want     []string
		err      error
	}{
		"another spelling":                     {folding{"IMG.JPG": 1}, "IMG.JPG", "img.jpg", []string{"img.jpg"}, nil},
		"asked for in a third spelling":        {folding{"IMG.JPG": 1}, "Img.jpg", "img.JPG", []string{"img.JPG"}, nil},
		"another spelling of a folder":         {folding{"A/x": 1}, "A/x", "a/x", []string{"a/x"}, nil},
		"a file with a name of its user's":     {folding{"IMG.JPG": 1, "mine": 1}, "IMG.JPG", "img.jpg", []string{"img.jpg", "mine"}, nil},
		"a move that was cut off":              {folding{"a": 1, "b": 1}, "a", "b", []string{"b"}, nil},
		"a move that was cut off, to a folder": {folding{"a/x": 1, "b/x": 1}, "a/x", "b/x", []string{"b/x"}, nil},
		"another file, in another spelling":    {folding{"a": 1, "B": 2}, "a", "b", []string{"B", "a"}, fs.ErrExist},
		"a free name":                          {folding{"a": 1}, "a", "b", []string{"b"}, nil},
	} {
		err := rename(c.disk, c.from, c.to, false)
		var got []string
		for n := range c.disk {
			got = append(got, n)
		}
		slices.Sort(got)
		if !errors.Is(err, c.err) || !slices.Equal(got, c.want) {
			t.Errorf("%s: %v %v", name, got, err)
		}
	}
}

// One folder under two names: a move from one to the other moves nothing, and loses nothing.
func TestMoveWithinALinkedFolder(t *testing.T) {
	for name, c := range map[string]struct{ link, to, from, dest string }{
		"a link":                    {"b", "a", "a/x.jpg", "b/x.jpg"},
		"a link, the other way":     {"b", "a", "b/x.jpg", "a/x.jpg"},
		"a link higher up":          {"b", "a", "a/sub/x.jpg", "b/sub/x.jpg"},
		"a link to a folder in one": {"b", "a/sub", "a/sub/x.jpg", "b/x.jpg"},
		"a link, and a new name":    {"b", "a", "a/x.jpg", "b/y.jpg"},
	} {
		dir := t.TempDir()
		f := opened(t, config.Folder{Name: "nas", Kind: config.Local, Path: dir})
		put(t, f, "a/sub/keep", []byte("k"))
		put(t, f, "a/x.jpg", []byte("one"))
		put(t, f, "a/sub/x.jpg", []byte("one"))
		if err := os.Symlink(filepath.FromSlash(c.to), filepath.Join(dir, c.link)); err != nil {
			t.Skip(err)
		}
		_, err := f.Move(ctx, c.from, c.dest)
		if got := string(read(t, f, c.dest)); err != nil || got != "one" || len(onDisk(dir)) != 4 {
			t.Error(name, err, got, onDisk(dir))
		}
	}
}

// Two entries for one file, in folders that are truly two, are a move that was cut off.
func TestRenameRemovesOnlyOnProof(t *testing.T) {
	d := unsure{folding{"a/x": 1, "b/x": 1}}
	if err := rename(d, "a/x", "b/x", false); err == nil || len(d.folding) != 2 {
		t.Error(err, d.folding)
	}
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "a"), []byte("one"), 0o644)
	os.WriteFile(filepath.Join(dir, "b"), []byte("another"), 0o644)
	if err := newLocal(dir).Rename(ctx, "a", "b", false); !errors.Is(err, fs.ErrExist) || len(onDisk(dir)) != 2 {
		t.Error(err, onDisk(dir))
	}
}

// unsure is a disk whose folders cannot be looked at.
type unsure struct{ folding }

func (unsure) sameFolder(string, string) (bool, error) { return false, fs.ErrPermission }

// On a real disk that ignores case, where one is named:
//
//	PIXELROLL_TEST_NOCASE_DIR=/mnt/ntfs go test ./internal/folder -run RealDisk
//
// The temporary folder is one already on macOS and Windows.
func TestRenameOnARealDiskThatIgnoresCase(t *testing.T) {
	dir, err := os.MkdirTemp(os.Getenv("PIXELROLL_TEST_NOCASE_DIR"), "nocase")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	f := opened(t, config.Folder{Name: "nas", Kind: config.Local, Path: dir})
	put(t, f, "Trip/IMG.JPG", []byte("one"))
	if _, err := os.Stat(filepath.Join(dir, "trip/img.jpg")); err != nil {
		t.Skip("this disk minds case")
	}
	for _, m := range [][2]string{{"Trip/IMG.JPG", "Trip/img.jpg"}, {"Trip/img.jpg", "trip/img.jpg"}, {"TRIP/Img.jpg", "trip/IMG.jpg"}} {
		if _, err := f.Move(ctx, m[0], m[1]); err != nil {
			t.Error(m, err)
		}
		if got := string(read(t, f, m[1])); got != "one" || len(onDisk(dir)) != 1 {
			t.Fatal(m, got, onDisk(dir))
		}
	}
	if _, err := f.Put(ctx, "trip/IMG.JPG", strings.NewReader("two"), 3, hexSum([]byte("two")), true); !errors.Is(err, fs.ErrExist) {
		t.Error("exclusive", err)
	}
	put(t, f, "other", []byte("two"))
	if _, err := f.Move(ctx, "other", "trip/IMG.JPG"); !errors.Is(err, fs.ErrExist) {
		t.Error("over another file", err)
	}
	if err := os.Link(filepath.Join(dir, "other"), filepath.Join(dir, "second")); err != nil {
		t.Fatal(err)
	}
	if _, err := f.Move(ctx, "other", "second"); err != nil || len(onDisk(dir)) != 2 || string(read(t, f, "second")) != "two" {
		t.Error("a move that was cut off", err, onDisk(dir))
	}
}

// Another spelling of a name, on every kind of storage. Whether it is another
// name is the storage's business; the file is there afterwards in any case.
func TestAnotherSpellingLosesNothing(t *testing.T) {
	each(t, func(t *testing.T, c config.Folder, dir string) {
		f := opened(t, c)
		put(t, f, "Trip/IMG.JPG", []byte("one"))
		name := "Trip/img.jpg"
		if _, err := f.Move(ctx, "Trip/IMG.JPG", name); errors.Is(err, fs.ErrExist) {
			name = "Trip/IMG.JPG"
		} else if err != nil {
			t.Error(err)
		}
		if got := string(read(t, f, name)); got != "one" || len(onDisk(dir)) != 1 {
			t.Error(got, onDisk(dir))
		}
	})
}
