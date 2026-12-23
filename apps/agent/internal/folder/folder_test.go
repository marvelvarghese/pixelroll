package folder

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math/rand/v2"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/channel"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

var ctx = context.Background()

func random(n int) []byte {
	b := make([]byte, n)
	r := rand.NewChaCha8([32]byte{byte(n)})
	r.Read(b)
	return b
}

func hexSum(b []byte) string { h := sha256.Sum256(b); return hex.EncodeToString(h[:]) }

func code(err error) string {
	var e *channel.Error
	if errors.As(outward(err), &e) {
		return e.Code
	}
	if err == nil {
		return ""
	}
	return "? " + err.Error()
}

func put(t *testing.T, f *Folder, name string, b []byte) *Facts {
	t.Helper()
	got, err := f.Put(ctx, name, bytes.NewReader(b), int64(len(b)), hexSum(b), false)
	if err != nil {
		t.Fatalf("put %s: %v", name, err)
	}
	return got
}

func read(t *testing.T, f *Folder, name string) []byte {
	t.Helper()
	var out []byte
	for {
		b, err := f.Read(ctx, name, int64(len(out)), pieceBytes, nil)
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		if out = append(out, b.Data...); len(b.Data) < pieceBytes {
			return out
		}
	}
}

func names(t *testing.T, f *Folder, prefix string, limit int) []string {
	t.Helper()
	var out []string
	for cursor := ""; ; {
		p, err := f.List(ctx, prefix, cursor, limit)
		if err != nil {
			t.Fatal(err)
		}
		if len(p.Entries) > limit {
			t.Fatalf("%d in a page of %d", len(p.Entries), limit)
		}
		for _, e := range p.Entries {
			out = append(out, e.Path)
		}
		if p.Cursor == nil {
			return out
		}
		cursor = *p.Cursor
	}
}

// onDisk is every file under dir, hidden ones too.
func onDisk(dir string) (out []string) {
	filepath.WalkDir(dir, func(p string, d fs.DirEntry, _ error) error {
		if d != nil && !d.IsDir() && d.Name() != Marker {
			rel, _ := filepath.Rel(dir, p)
			out = append(out, filepath.ToSlash(rel))
		}
		return nil
	})
	return out
}

func opened(t *testing.T, c config.Folder) *Folder {
	t.Helper()
	s, err := NewSet(config.Dir(t.TempDir()), []config.Folder{c})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	f := s.Get(c.Name)
	if !c.ReadOnly {
		id, err := f.Mark(ctx)
		if err != nil || !isID(id) {
			t.Fatal(id, err)
		}
		f.ID = id
	}
	return f
}

// each runs a test on every kind of storage that can be had here. dir is where its files are.
func each(t *testing.T, test func(t *testing.T, c config.Folder, dir string)) {
	real := func(t *testing.T) string {
		d := t.TempDir()
		// A disk that ignores case, where there is one: see local_test.go.
		if on := os.Getenv("PIXELROLL_TEST_NOCASE_DIR"); on != "" {
			d, _ = os.MkdirTemp(on, "folder")
			t.Cleanup(func() { os.RemoveAll(d) })
		}
		d, _ = filepath.EvalSymlinks(d)
		return d
	}
	t.Run("local", func(t *testing.T) { d := real(t); test(t, config.Folder{Name: "nas", Kind: config.Local, Path: d}, d) })
	t.Run("sftp", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("paths of another system")
		}
		d := real(t)
		c, _ := goSFTP(t, d)
		test(t, c, d)
	})
	t.Run("openssh", func(t *testing.T) { d := real(t); test(t, openssh(t, d), d) })
	t.Run("samba", func(t *testing.T) { d := real(t); test(t, samba(t, d), d) })
	t.Run("samba, in a folder of the share", func(t *testing.T) {
		d := real(t)
		os.Mkdir(filepath.Join(d, "photos"), 0o755)
		c := samba(t, d)
		c.Path = "photos"
		test(t, c, filepath.Join(d, "photos"))
	})
}

func TestFiles(t *testing.T) {
	each(t, func(t *testing.T, c config.Folder, dir string) {
		f := opened(t, c)
		if err := f.Check(ctx); err != nil {
			t.Fatal(err)
		}
		if left := onDisk(dir); len(left) != 0 {
			t.Fatal("the check left", left)
		}
		if _, err := os.Stat(filepath.Join(dir, ".pixelroll")); err == nil {
			t.Fatal("the check left its folder")
		}
		big := random(3<<20 + 17)
		for name, b := range map[string][]byte{"2024/06/été (1).jpg": big, "2024/写真.heic": []byte("x"), "empty": {}} {
			p := put(t, f, name, b)
			s, err := f.Stat(ctx, name, true)
			if err != nil || *s != *p || s.SHA256 != hexSum(b) || s.Size != int64(len(b)) || s.ModifiedAt == 0 {
				t.Fatalf("%s: %+v %+v %v", name, s, p, err)
			}
			if !bytes.Equal(read(t, f, name), b) {
				t.Fatalf("%s: other bytes", name)
			}
		}
		r, err := f.Read(ctx, "2024/06/été (1).jpg", 1<<20, 1000, nil)
		if err != nil || !bytes.Equal(r.Data, big[1<<20:1<<20+1000]) {
			t.Fatal("a piece", err)
		}
		if r, err := f.Read(ctx, "2024/写真.heic", 5, 10, nil); err != nil || len(r.Data) != 0 {
			t.Fatal("beyond the end", err)
		}
		put(t, f, "2024/写真.heic", []byte("other"))
		if string(read(t, f, "2024/写真.heic")) != "other" {
			t.Fatal("not replaced")
		}
		if _, err := f.Stat(ctx, "2024/06", true); code(err) != channel.NotFound {
			t.Fatal("a folder is no file:", err)
		}
		for _, theirs := range []string{"2024/写真.heic", "2024/06"} {
			if _, err := f.Put(ctx, theirs, strings.NewReader("mine"), 4, hexSum([]byte("mine")), true); code(err) != channel.Conflict {
				t.Fatal("not alone:", err)
			}
		}
		id, _ := f.OpenPart(ctx, "2024/写真.heic", 4)
		f.WritePart(ctx, "2024/写真.heic", id, 0, []byte("mine"))
		if _, err := f.FinishPart(ctx, "2024/写真.heic", id, 4, "", true); code(err) != channel.Conflict {
			t.Fatal("not alone, in parts:", err)
		}
		f.DropPart(ctx, "2024/写真.heic", id)
		if _, err := f.Put(ctx, "alone", strings.NewReader("mine"), 4, hexSum([]byte("mine")), true); err != nil {
			t.Fatal(err)
		}
		f.Delete(ctx, "alone")
		if string(read(t, f, "2024/写真.heic")) != "other" {
			t.Fatal("written over")
		}
		if _, err := f.Put(ctx, "2024/06", strings.NewReader(""), 0, hexSum(nil), false); code(err) != channel.Conflict {
			t.Fatal("a file in a folder's place:", err)
		}
		if _, err := f.Put(ctx, "empty/x", strings.NewReader(""), 0, hexSum(nil), false); err == nil {
			t.Fatal("a file in a file")
		}

		if _, err := f.Move(ctx, "empty", "2024/写真.heic"); code(err) != channel.Conflict {
			t.Fatal("moved over another:", err)
		}
		if m, err := f.Move(ctx, "2024/写真.heic", "b/c.heic"); err != nil || m.Size != 5 || m.SHA256 != hexSum([]byte("other")) {
			t.Fatal("move", m, err)
		}
		if _, err := f.Move(ctx, "2024/写真.heic", "b/c.heic"); code(err) != channel.NotFound {
			t.Fatal("moved twice:", err)
		}
		for range 2 {
			if err := f.Delete(ctx, "b/c.heic"); err != nil {
				t.Fatal(err)
			}
		}
		for _, sum := range []bool{true, false} {
			if _, err := f.Stat(ctx, "b/c.heic", sum); code(err) != channel.NotFound {
				t.Fatal("deleted:", err)
			}
		}
		if _, err := f.Read(ctx, "nowhere/x", 0, 1, nil); code(err) != channel.NotFound {
			t.Fatal(err)
		}
		if q, err := f.Quota(ctx); err != nil || q["totalBytes"] <= q["usedBytes"] || q["totalBytes"] < 1<<20 {
			t.Fatal("quota", q, err)
		}
		if got := onDisk(dir); !slices.Equal(got, []string{"2024/06/été (1).jpg", "empty"}) {
			t.Fatal(got)
		}
	})
}

func TestNothingHalf(t *testing.T) {
	each(t, func(t *testing.T, c config.Folder, dir string) {
		f := opened(t, c)
		put(t, f, "a/x.jpg", []byte("good"))
		b := random(1 << 20)
		cut := io.MultiReader(bytes.NewReader(b[:1000]), errReader{})
		if _, err := f.Put(ctx, "a/x.jpg", cut, int64(len(b)), hexSum(b), false); err == nil {
			t.Fatal("half a file")
		}
		if _, err := f.Put(ctx, "a/x.jpg", bytes.NewReader(b[:1000]), int64(len(b)), hexSum(b), false); code(err) != channel.Unavailable {
			t.Fatal("a short one:", err)
		}
		if _, err := f.Put(ctx, "a/x.jpg", bytes.NewReader(b), int64(len(b)-1), hexSum(b[:len(b)-1]), false); code(err) != channel.Unavailable {
			t.Fatal("a long one:", err)
		}
		if _, err := f.Put(ctx, "a/x.jpg", bytes.NewReader(b), int64(len(b)), hexSum(b[1:]), false); code(err) != channel.Unavailable {
			t.Fatal("another one:", err)
		}
		called, off := context.WithCancel(ctx)
		if _, err := f.Put(called, "a/x.jpg", readerFunc(func(p []byte) (int, error) { off(); return copy(p, "abc"), nil }), 1<<30, "", false); err == nil {
			t.Fatal("called off")
		}
		if string(read(t, f, "a/x.jpg")) != "good" {
			t.Fatal("the good file is gone")
		}
		if got := onDisk(dir); !slices.Equal(got, []string{"a/x.jpg"}) {
			t.Fatal("left", got)
		}
	})
}

type errReader struct{}

func (errReader) Read([]byte) (int, error) { return 0, errors.New("cut") }

type readerFunc func([]byte) (int, error)

func (f readerFunc) Read(b []byte) (int, error) { return f(b) }

func TestParts(t *testing.T) {
	each(t, func(t *testing.T, c config.Folder, dir string) {
		f := opened(t, c)
		b := random(2_500_000)
		const n = 1_000_000
		pieces := [][]byte{b[:n], b[n : 2*n], b[2*n:]}
		for name, restart := range map[string]bool{"v/1.mp4": false, "v/2.mp4": true} {
			id, err := f.OpenPart(ctx, name, int64(len(b)))
			if err != nil {
				t.Fatal(err)
			}
			if _, err := f.WritePart(ctx, name, id, 5, pieces[0]); code(err) != channel.Invalid {
				t.Fatal("a gap:", err)
			}
			for i, p := range pieces {
				// Sent twice: the answer was lost.
				for range 2 {
					if held, err := f.WritePart(ctx, name, id, int64(i*n), p); err != nil || held != int64(i*n+len(p)) {
						t.Fatal(held, err)
					}
				}
				if held, err := f.HeldPart(ctx, name, id, int64(len(b))); err != nil || held != int64(i*n+len(p)) {
					t.Fatal("held", held, err)
				}
				if restart {
					f = opened(t, c)
				}
				if i < 2 {
					if _, err := f.FinishPart(ctx, name, id, int64(len(b)), "", false); code(err) != channel.Invalid {
						t.Fatal("finished early:", err)
					}
				}
			}
			if got := names(t, f, "v/", 10); slices.Contains(got, name) {
				t.Fatal("seen before it was whole", got)
			}
			if _, err := f.FinishPart(ctx, name, id, int64(len(b)), hexSum(b[1:]), false); code(err) != channel.Conflict {
				t.Fatal("other bytes:", err)
			}
			for range 2 {
				if done, err := f.FinishPart(ctx, name, id, int64(len(b)), hexSum(b), false); err != nil || done.SHA256 != hexSum(b) {
					t.Fatal(done, err)
				}
			}
			if held, err := f.HeldPart(ctx, name, id, int64(len(b))); err != nil || held != int64(len(b)) {
				t.Fatal("finished, held", held, err)
			}
			if !bytes.Equal(read(t, f, name), b) {
				t.Fatal("other bytes")
			}
		}
		id, _ := f.OpenPart(ctx, "v/3.mp4", 10)
		f.WritePart(ctx, "v/3.mp4", id, 0, []byte("12345"))
		for range 2 {
			if err := f.DropPart(ctx, "v/3.mp4", id); err != nil {
				t.Fatal(err)
			}
		}
		if held, err := f.HeldPart(ctx, "v/3.mp4", id, 10); err != nil || held != -1 {
			t.Fatal("dropped", held, err)
		}
		if got := onDisk(dir); !slices.Equal(got, []string{"v/1.mp4", "v/2.mp4"}) {
			t.Fatal(got)
		}
	})
}

func TestListing(t *testing.T) {
	each(t, func(t *testing.T, c config.Folder, dir string) {
		f := opened(t, c)
		// "a.txt" sorts between "a" and "a/…" by bytes, which is where walks go wrong.
		want := []string{"a/1", "a/b/2", "a/b/3", "a-1/x", "a.txt", "b", "z/y/x/w"}
		for _, n := range want {
			put(t, f, n, []byte(n))
		}
		for _, n := range []string{"@eaDir/x", "a/@eaDir/thumb", "#recycle/old", "a/Thumbs.db"} {
			os.MkdirAll(filepath.Dir(filepath.Join(dir, n)), 0o755)
			os.WriteFile(filepath.Join(dir, n), nil, 0o644)
		}
		// Samba would show it under a name of its own.
		if c.Kind != config.SMB {
			os.WriteFile(filepath.Join(dir, "bad\nname"), nil, 0o644)
		}
		slices.Sort(want)
		for _, limit := range []int{1, 2, 3, 100} {
			got := names(t, f, "", limit)
			slices.Sort(got)
			if !slices.Equal(got, want) {
				t.Fatalf("pages of %d: %q", limit, got)
			}
		}
		for prefix, n := range map[string]int{"a": 5, "a/": 3, "a/b/": 2, "a/b/3": 1, "nothing/": 0, "z/y": 1, "b": 1, "b/": 0} {
			if got := names(t, f, prefix, 2); len(got) != n {
				t.Errorf("%q: %q", prefix, got)
			}
		}
		// Files that came and went between two pages.
		p, _ := f.List(ctx, "", "", 3)
		f.Delete(ctx, *p.Cursor)
		put(t, f, "zz", nil)
		if q, err := f.List(ctx, "", *p.Cursor, 100); err != nil || len(q.Entries) != len(want)-3+1 {
			t.Error(q, err)
		}
	})
}

func TestStaysInside(t *testing.T) {
	each(t, func(t *testing.T, c config.Folder, dir string) {
		f := opened(t, c)
		outside := t.TempDir()
		os.WriteFile(filepath.Join(outside, "secret"), []byte("secret"), 0o600)
		put(t, f, "in/x", []byte("x"))
		os.Symlink(outside, filepath.Join(dir, "out"))
		os.Symlink(filepath.Join(outside, "secret"), filepath.Join(dir, "leaf"))
		os.Symlink("../"+filepath.Base(outside), filepath.Join(dir, "up"))
		for _, name := range []string{"out/secret", "leaf", "up/secret"} {
			if r, err := f.Read(ctx, name, 0, 100, nil); err == nil {
				t.Errorf("read %s: %q", name, r.Data)
			}
			if _, err := f.Stat(ctx, name, true); err == nil {
				t.Errorf("stat %s", name)
			}
			f.Delete(ctx, name)
			f.Move(ctx, name, "taken")
			f.WritePart(ctx, name, newID(), 0, []byte("x"))
		}
		for _, name := range []string{"out/new", "out/deep/new", "up/new"} {
			if _, err := f.Put(ctx, name, strings.NewReader("x"), 1, hexSum([]byte("x")), false); err == nil {
				t.Errorf("wrote %s", name)
			}
			if _, err := f.OpenPart(ctx, name, 1); err == nil {
				t.Errorf("began %s", name)
			}
			if _, err := f.Move(ctx, "in/x", name); err == nil {
				t.Errorf("moved to %s", name)
			}
		}
		// A link itself may be replaced; what it points to may not be touched.
		f.Put(ctx, "leaf", strings.NewReader("x"), 1, hexSum([]byte("x")), false)
		if got := onDisk(outside); !slices.Equal(got, []string{"secret"}) {
			t.Errorf("outside is now %v", got)
		}
		if b, _ := os.ReadFile(filepath.Join(outside, "secret")); string(b) != "secret" {
			t.Errorf("the secret is now %q", b)
		}
		for _, n := range names(t, f, "", 100) {
			if n != "in/x" && n != "leaf" {
				t.Errorf("listed %s", n)
			}
		}
		if p, err := f.List(ctx, "out/", "", 100); err == nil && len(p.Entries) != 0 {
			t.Errorf("listed %v", p.Entries)
		}
	})
	for _, name := range []string{"", "/etc/passwd", "../x", "a/../../x", "a//b", "./a", "a/.", "a/..", "x\x00y", "a\nb", "\xff", strings.Repeat("a", 256), ".x.pxr-part", "a/.pixelroll-folder", "a/@eaDir/x"} {
		if _, err := cleanName(name, false); err == nil {
			t.Errorf("%q was accepted", name)
		}
	}
	for _, name := range []string{`a\..\..\b`, "a:stream", "C:/x", "a.", "a ", "x?"} {
		if _, err := cleanName(name, true); err == nil {
			t.Errorf("%q was accepted for Windows", name)
		}
	}
}

func TestReadOnly(t *testing.T) {
	each(t, func(t *testing.T, c config.Folder, dir string) {
		os.WriteFile(filepath.Join(dir, "theirs"), []byte("theirs"), 0o644)
		c.ReadOnly = true
		f := opened(t, c)
		if err := f.Check(ctx); err != nil {
			t.Fatal(err)
		}
		_, p := f.Put(ctx, "x", strings.NewReader(""), 0, hexSum(nil), false)
		_, m := f.Move(ctx, "theirs", "mine")
		_, o := f.OpenPart(ctx, "x", 1)
		_, w := f.WritePart(ctx, "x", newID(), 0, nil)
		_, fin := f.FinishPart(ctx, "x", newID(), 0, "", false)
		for i, err := range []error{p, m, o, w, fin, f.Delete(ctx, "theirs"), f.DropPart(ctx, "x", newID())} {
			if code(err) != channel.Refused {
				t.Error(i, err)
			}
		}
		if string(read(t, f, "theirs")) != "theirs" || !slices.Equal(onDisk(dir), []string{"theirs"}) {
			t.Error(onDisk(dir))
		}
		// An empty mount point is not a folder whose files are gone.
		os.Remove(filepath.Join(dir, "theirs"))

		if _, err := f.Stat(ctx, "theirs", false); code(err) != channel.Unavailable {
			t.Error(err)
		}
	})
}

func TestTheDiskIsUnplugged(t *testing.T) {
	each(t, func(t *testing.T, c config.Folder, dir string) {
		f := opened(t, c)
		put(t, f, "x", []byte("x"))
		os.Remove(filepath.Join(dir, "x"))
		os.Remove(filepath.Join(dir, Marker))

		_, s := f.Stat(ctx, "x", false)
		_, r := f.Read(ctx, "x", 0, 1, nil)
		_, p := f.Put(ctx, "x", strings.NewReader(""), 0, hexSum(nil), false)
		_, l := f.List(ctx, "", "", 10)
		_, in := f.List(ctx, "a/", "", 10)
		_, h := f.HeldPart(ctx, "y", strings.Repeat("0", 32), 1)
		for i, err := range []error{s, r, p, f.Delete(ctx, "x"), l, in, h} {
			if code(err) != channel.Unavailable {
				t.Error(i, err)
			}
		}
		if got := onDisk(dir); len(got) != 0 {
			t.Error("wrote into the empty mount point:", got)
		}
	})
	f := opened(t, config.Folder{Name: "nas", Kind: config.Local, Path: t.TempDir()})
	f.b.(*local).root.Close()
	f.b = newLocal(filepath.Join(t.TempDir(), "gone"))

	if _, err := f.Stat(ctx, "x", false); code(err) != channel.Unavailable {
		t.Error(err)
	}
}

// The disk goes between the first byte and the last, or is back a moment later:
// nothing learned from the empty directory is kept.
func TestTheDiskGoesMeanwhile(t *testing.T) {
	each(t, func(t *testing.T, c config.Folder, dir string) {
		f := opened(t, c)
		put(t, f, "a/x", []byte("x"))
		away := func(yes bool) {
			from, to := filepath.Join(dir, Marker), filepath.Join(dir, "elsewhere")
			if !yes {
				from, to = to, from
			}
			if err := os.Rename(from, to); err != nil {
				t.Fatal(err)
			}
		}
		_, err := f.Put(ctx, "new", io.MultiReader(strings.NewReader("ab"), readerFunc(func([]byte) (int, error) { away(true); return 0, io.EOF })), 2, hexSum([]byte("ab")), false)
		if code(err) != channel.Unavailable {
			t.Error("put", err)
		}
		if got := onDisk(dir); slices.Contains(got, "new") || len(got) != 2 {
			t.Error("left", got)
		}
		if _, err := f.List(ctx, "", "", 10); code(err) != channel.Unavailable {
			t.Error("list", err)
		}
		away(false)
		if got := names(t, f, "", 10); !slices.Equal(got, []string{"a/x"}) {
			t.Error(got)
		}
	})
}

// Killed between the old file's stepping aside and the new one's taking its name.
func TestAFileThatSteppedAside(t *testing.T) {
	each(t, func(t *testing.T, c config.Folder, dir string) {
		if c.Kind == config.Local {
			t.Skip("it never steps aside there")
		}
		f := opened(t, c)
		aside := func() {
			f.stale("a/x")
			if err := os.Rename(filepath.Join(dir, "a/x"), filepath.Join(dir, "a/x"+oldSuffix)); err != nil {
				t.Fatal(err)
			}
		}
		put(t, f, "a/x", []byte("old"))
		aside()
		if got := string(read(t, f, "a/x")); got != "old" {
			t.Error(got)
		}
		aside()
		if got := names(t, f, "", 10); !slices.Equal(got, []string{"a/x"}) {
			t.Error("listed", got)
		}
		aside()
		if _, err := f.Put(ctx, "a/x", strings.NewReader(""), 0, hexSum(nil), true); code(outward(err)) != channel.Conflict {
			t.Error("exclusive", err)
		}
		aside()
		f.sweep(ctx, ".")
		if got := onDisk(dir); !slices.Equal(got, []string{"a/x"}) {
			t.Error("swept", got)
		}
		// What was deleted does not come back.
		os.WriteFile(filepath.Join(dir, "a/x"+oldSuffix), []byte("older"), 0o666)
		if err := f.Delete(ctx, "a/x"); err != nil {
			t.Error(err)
		}
		if _, err := f.Stat(ctx, "a/x", false); code(outward(err)) != channel.NotFound {
			t.Error("came back", err)
		}
	})
}

func TestAMoveThatWasCutOff(t *testing.T) {
	dir := t.TempDir()
	f := opened(t, config.Folder{Name: "nas", Kind: config.Local, Path: dir})
	put(t, f, "a", []byte("x"))
	if err := os.Link(filepath.Join(dir, "a"), filepath.Join(dir, "b")); err != nil {
		t.Skip(err)
	}
	if _, err := f.Move(ctx, "a", "b"); err != nil {
		t.Error(err)
	}
	if got := onDisk(dir); !slices.Equal(got, []string{"b"}) {
		t.Error(got)
	}
}

func TestAFailureDropsItsOwnConnection(t *testing.T) {
	n, closed := 0, make(chan int, 3)
	d := &dialed[int]{dial: func(context.Context) (int, error) { n++; return n, nil }, close: func(c int) { closed <- c }}
	one, _, _ := d.get(ctx)
	d.drop(one)
	two, _, _ := d.get(ctx)
	d.drop(one)
	if again, fresh, _ := d.get(ctx); fresh || again != two || <-closed != one || len(closed) != 0 {
		t.Error("the connection in use was dropped")
	}
}

// Another disk of PixelRoll's is where this one belongs: its files are not this one's.
func TestAnotherDiskInItsPlace(t *testing.T) {
	each(t, func(t *testing.T, c config.Folder, dir string) {
		f := opened(t, c)
		put(t, f, "x", []byte("x"))
		marker := filepath.Join(dir, Marker)
		mine, _ := os.ReadFile(marker)
		os.Remove(filepath.Join(dir, "x"))
		os.WriteFile(marker, []byte(markerText+markerWord+newID()+"\n"), 0o666)
		os.Chtimes(marker, time.Now(), time.Now().Add(-time.Hour))
		_, s := f.Stat(ctx, "x", false)
		_, p := f.Put(ctx, "y", strings.NewReader(""), 0, hexSum(nil), false)
		_, l := f.List(ctx, "", "", 10)
		_, q := f.Quota(ctx)
		for i, err := range []error{s, p, l, q} {
			if code(err) != channel.Unavailable {
				t.Error(i, err)
			}
		}
		os.WriteFile(marker, mine, 0o666)
		if _, err := f.Quota(ctx); err != nil {
			t.Error("back", err)
		}
		// Added again, from here or from another machine, it is the same folder.
		if id, err := f.Mark(ctx); id != f.ID || err != nil {
			t.Error(id, err)
		}
	})
}

func TestAFolderInAFolder(t *testing.T) {
	each(t, func(t *testing.T, c config.Folder, dir string) {
		f := opened(t, c)
		os.MkdirAll(filepath.Join(dir, "a", "b"), 0o777)
		c.Path = strings.TrimPrefix(c.Path+"/a/b", "/")
		if c.Kind != config.SMB {
			c.Path = f.Path + "/a/b"
		}
		if got := Above(ctx, c); !slices.Equal(got, []string{f.ID}) {
			t.Error(got, f.ID)
		}
	})
}

// Called off while it waited its turn, a change does not begin: the name may have been written anew.
func TestWaitingWorkThatIsCalledOff(t *testing.T) {
	each(t, func(t *testing.T, c config.Folder, dir string) {
		f := opened(t, c)
		put(t, f, "x", []byte("x"))
		for name, change := range map[string]func(context.Context) error{
			"delete": func(ctx context.Context) error { return f.Delete(ctx, "x") },
			"move":   func(ctx context.Context) error { _, err := f.Move(ctx, "x", "y"); return err },
			"put": func(ctx context.Context) error {
				_, err := f.Put(ctx, "x", strings.NewReader("z"), 1, hexSum([]byte("z")), false)
				return err
			},
		} {
			called, off := context.WithCancel(ctx)
			f.names.Lock()
			done := make(chan error)
			go func() { done <- change(called) }()
			time.Sleep(100 * time.Millisecond)
			off()
			f.names.Unlock()
			if err := <-done; !errors.Is(err, context.Canceled) {
				t.Error(name, err)
			}
			if got := string(read(t, f, "x")); got != "x" {
				t.Error(name, got)
			}
		}
	})
}

// slowLine is a way to a server whose answers can be held up.
func slowLine(t *testing.T, to string) (address string, hold func(bool)) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	var gate sync.RWMutex
	go func() {
		for {
			a, err := l.Accept()
			if err != nil {
				return
			}
			b, err := net.Dial("tcp", to)
			if err != nil {
				a.Close()
				return
			}
			go func() { io.Copy(b, a); b.Close() }()
			go func() {
				defer a.Close()
				buf := make([]byte, 64<<10)
				for {
					n, err := b.Read(buf)
					gate.RLock()
					a.Write(buf[:n])
					gate.RUnlock()
					if err != nil {
						return
					}
				}
			}()
		}
	}()
	return l.Addr().String(), func(on bool) {
		if on {
			gate.Lock()
		} else {
			gate.Unlock()
		}
	}
}

// A change of names that has begun is not left behind to take effect later.
func TestAChangeThatHasBegunIsSeenThrough(t *testing.T) {
	each(t, func(t *testing.T, c config.Folder, dir string) {
		if c.Kind == config.Local {
			t.Skip("nothing is waited for there")
		}
		var hold func(bool)
		c.Host, hold = slowLine(t, c.Host)
		f := opened(t, c)
		put(t, f, "a", []byte("a"))
		put(t, f, "b", []byte("b"))
		for name, change := range map[string]func(context.Context) error{
			"remove": func(ctx context.Context) error { return f.b.Remove(ctx, "a") },
			"rename": func(ctx context.Context) error { return f.b.Rename(ctx, "b", "c", true) },
		} {
			called, off := context.WithCancel(ctx)
			hold(true)
			done := make(chan error, 1)
			go func() { done <- change(called) }()
			time.Sleep(100 * time.Millisecond)
			off()
			select {
			case err := <-done:
				hold(false)
				t.Error(name, "came back while it was going on:", err)
				continue
			case <-time.After(300 * time.Millisecond):
			}
			hold(false)
			if err := <-done; err != nil {
				t.Error(name, err)
			}
			if err := change(called); !errors.Is(err, context.Canceled) {
				t.Error(name, "began after it was called off:", err)
			}
		}
		if got := onDisk(dir); !slices.Equal(got, []string{"c"}) {
			t.Error(got)
		}
	})
}

func TestAFileThatChanges(t *testing.T) {
	dir := t.TempDir()
	f := opened(t, config.Folder{Name: "nas", Kind: config.Local, Path: dir})
	was := put(t, f, "x", []byte("12345"))
	was.SHA256 = ""
	if _, err := f.Read(ctx, "x", 0, 5, was); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(dir, "x"), []byte("67890"), 0o644)
	os.Chtimes(filepath.Join(dir, "x"), time.Now(), time.Now().Add(time.Hour))
	if _, err := f.Read(ctx, "x", 0, 5, was); code(err) != channel.Changed {
		t.Fatal(err)
	}
	if s, err := f.Stat(ctx, "x", true); err != nil || s.SHA256 != hexSum([]byte("67890")) {
		t.Fatal("an old checksum", s, err)
	}
}

func TestSumsAreKept(t *testing.T) {
	d := config.Dir(t.TempDir())
	e := Entry{Size: 5, Modified: time.Now()}
	s := openSums(d)
	for i := range 3000 {
		s.put("nas", fmt.Sprint(i%10), e, fmt.Sprint(i))
	}
	s.forget("nas", "3")
	s.close()
	if st, _ := os.Stat(d.State(sumsFile)); st.Size() > 200*1100 || (runtime.GOOS != "windows" && st.Mode().Perm() != 0o600) {
		t.Error("the file is", st.Size(), st.Mode())
	}
	os.WriteFile(d.State(sumsFile)+"x", nil, 0o600)
	w, _ := os.OpenFile(d.State(sumsFile), os.O_APPEND|os.O_WRONLY, 0)
	w.WriteString(`{"k":"nas/4","s":`)
	w.Close()
	s = openSums(d)
	if s.get("nas", "4", e) != "2994" || s.get("nas", "3", e) != "" || s.get("nas", "4", Entry{Size: 6, Modified: e.Modified}) != "" {
		t.Error(s.known)
	}
	x := s.known["nas/4"]
	x.At = time.Now().Add(-sumsFor - time.Minute).Unix()
	s.known["nas/4"] = x
	if s.get("nas", "4", e) != "" {
		t.Error("held for ever")
	}
}

func TestSweep(t *testing.T) {
	dir := t.TempDir()
	f := opened(t, config.Folder{Name: "nas", Kind: config.Local, Path: dir})
	id, _ := f.OpenPart(ctx, "a/new", 1)
	old, _ := f.OpenPart(ctx, "a/old", 1)
	long := time.Now().Add(-9 * 24 * time.Hour)
	theirs := filepath.Join(dir, "a", ".mine.pxr-part")
	os.WriteFile(theirs, nil, 0o644)
	os.Chtimes(theirs, long, long)
	os.Chtimes(filepath.Join(dir, partName("a/old", old)), long, long)
	f.sweep(ctx, ".")
	if got := onDisk(dir); len(got) != 2 || !slices.Contains(got, partName("a/new", id)) {
		t.Error(got)
	}
}

func TestSFTPServer(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("paths of another system")
	}
	dir, _ := filepath.EvalSymlinks(t.TempDir())
	c, cut := goSFTP(t, dir)
	f := opened(t, c)
	put(t, f, "x", []byte("x"))
	// The NAS restarted: the next call finds a new connection by itself.
	cut()
	if string(read(t, f, "x")) != "x" {
		t.Error("after a cut")
	}
	l, print, err := HostKey(ctx, c.Host)
	if err != nil || l != c.HostKey || !strings.HasPrefix(print, "SHA256:") {
		t.Error(l, print, err)
	}
	other, _ := newKey(t)
	c.HostKey = line(other.PublicKey())
	bad := opened2(t, c)
	if _, err := bad.Stat(ctx, "x", false); code(err) != channel.Unavailable || !strings.Contains(err.Error(), "not the one confirmed") {
		t.Error("another host key:", err)
	}
	c.HostKey, c.Password = l, "wrong-password"
	bad = opened2(t, c)
	if _, err := bad.Stat(ctx, "x", false); code(err) != channel.Unavailable || strings.Contains(err.Error(), "wrong-password") {
		t.Error("another password:", err)
	}
}

func opened2(t *testing.T, c config.Folder) *Folder {
	s, err := NewSet(config.Dir(t.TempDir()), []config.Folder{c})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s.Get(c.Name)
}

func TestSambaSignIn(t *testing.T) {
	c := samba(t, t.TempDir())
	c.Password = "wrong-password"
	if _, err := opened2(t, c).Stat(ctx, "x", false); code(err) != channel.Unavailable || strings.Contains(err.Error(), "wrong-password") {
		t.Error(err)
	}
	c.Password, c.Share = testPassword, "other"
	if _, err := opened2(t, c).Stat(ctx, "x", false); code(err) != channel.Unavailable {
		t.Error(err)
	}
}
