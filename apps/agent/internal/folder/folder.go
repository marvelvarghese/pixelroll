package folder

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"hash"
	"io"
	"io/fs"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/channel"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

const (
	pieceBytes = channel.PieceBytes
	// Kept free on a disk, so that PixelRoll is never what fills it.
	keepFree = 256 << 20
	// A larger file whose checksum is not known is not read for it alone.
	sumAtMost = 1 << 30
	// A file sent in parts that nobody went on with is taken away after this long.
	partsFor = 8 * 24 * time.Hour
	maxPage  = 1000
)

// Folder is one of the user's folders.
type Folder struct {
	config.Folder
	b    Backend
	sums *sums

	// One change to the names in a folder at a time.
	names sync.Mutex
	// The marker that was last read and right: it is read again when it is another file.
	marker Entry

	mu       sync.Mutex
	parts    map[string]*part
	listings map[string]listing
}

// part is a file that arrives in parts, as far as this process saw it.
type part struct {
	mu   sync.Mutex
	next int64
	h    hash.Hash
}

type listing struct {
	at      time.Time
	entries []Entry
}

func newFolder(f config.Folder, s *sums) (*Folder, error) {
	b, err := Open(f)
	if err != nil {
		return nil, err
	}
	return &Folder{Folder: f, b: b, sums: s, parts: map[string]*part{}, listings: map[string]listing{}}, nil
}

// Facts is what PixelRoll is told about a file.
type Facts struct {
	Size       int64  `json:"size"`
	ModifiedAt int64  `json:"modifiedAt"`
	SHA256     string `json:"sha256,omitempty"`
}

func facts(e Entry, sha string) *Facts {
	return &Facts{Size: e.Size, ModifiedAt: e.Modified.UnixMilli(), SHA256: sha}
}

func (f *Folder) clean(name string) (string, error) { return cleanName(name, windowsNames(f.Kind)) }

func (f *Folder) writable() error {
	if f.ReadOnly {
		return channel.Fail(channel.Refused, "the agent's user made this folder read-only")
	}
	return nil
}

// here makes sure that the folder is the one that was added: an unplugged disk
// leaves an empty directory behind, and files must be neither missed in it nor
// written to it. It looks each time: a disk can go at any moment.
func (f *Folder) here(ctx context.Context) error {
	err := f.look(ctx)
	if err != nil {
		// What was listed may have been the empty directory.
		f.mu.Lock()
		clear(f.listings)
		f.mu.Unlock()
	}
	return err
}

func (f *Folder) look(ctx context.Context) error {
	gone := channel.Fail(channel.Unavailable, "the disk or share that belongs in this folder is not there")
	if f.ReadOnly {
		// Nothing of ours is in it; an empty one is taken for gone.
		all, err := f.b.List(ctx, ".")
		if errors.Is(err, fs.ErrNotExist) || (err == nil && len(all) == 0) {
			return gone
		}
		return shut(err)
	}
	e, err := f.b.Stat(ctx, Marker)
	if errors.Is(err, fs.ErrNotExist) {
		return gone
	}
	if err != nil {
		return shut(err)
	}
	f.mu.Lock()
	known := f.marker.Size == e.Size && f.marker.Modified.Equal(e.Modified)
	f.mu.Unlock()
	if known || f.ID == "" {
		return nil
	}
	id, err := markerID(ctx, f.b)
	if err != nil {
		return shut(err)
	}
	if id != f.ID {
		return channel.Fail(channel.Unavailable, "another disk or share is in the place of this folder")
	}
	f.mu.Lock()
	f.marker = e
	f.mu.Unlock()
	return nil
}

// shut says of a folder that lets nobody in what is said of one that is not there.
func shut(err error) error {
	if errors.Is(err, fs.ErrPermission) {
		return channel.Fail(channel.Unavailable, "the agent's user may not open this folder")
	}
	return err
}

const (
	markerText = "PixelRoll looks for this file to know that the right disk is connected. Leave it here.\n"
	markerWord = "id: "
)

// markerID reads which folder this is. Empty: the marker does not say.
func markerID(ctx context.Context, b Backend) (string, error) {
	r, err := b.Open(ctx, Marker)
	if err != nil {
		return "", err
	}
	defer r.Close()
	buf := make([]byte, 1000)
	n, err := r.ReadAt(buf, 0)
	if err != nil && !errors.Is(err, io.EOF) {
		return "", err
	}
	for _, line := range strings.Split(string(buf[:n]), "\n") {
		if id, ok := strings.CutPrefix(line, markerWord); ok && isID(id) {
			return id, nil
		}
	}
	return "", nil
}

// Mark puts the marker in a folder that is being added, and returns the id in
// it. A folder that was added before, on this machine or another, keeps its own.
func (f *Folder) Mark(ctx context.Context) (string, error) {
	id, err := markerID(ctx, f.b)
	if f.ReadOnly && errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}
	if err == nil && (id != "" || f.ReadOnly) {
		return id, nil
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return "", err
	}
	id = newID()
	w, err := f.b.OpenPart(ctx, Marker)
	if err != nil {
		return "", err
	}
	_, err = w.WriteAt([]byte(markerText+markerWord+id+"\n"), 0)
	return id, errors.Join(err, w.Close())
}

// Above looks for folders of PixelRoll's that this one is in, when it is added:
// what is in both is one file. Those that cannot be looked at are left out.
func Above(ctx context.Context, c config.Folder) (ids []string) {
	for at := c.Path; ; {
		up := parentPath(c.Kind, at)
		if up == at || len(ids) == 8 {
			return ids
		}
		at = up
		c.Path = at
		b, err := Open(c)
		if err != nil {
			return ids
		}
		if id, err := markerID(ctx, b); err == nil && id != "" {
			ids = append(ids, id)
		}
		b.Close()
	}
}

func parentPath(kind, at string) string {
	if kind == config.Local {
		return filepath.Dir(at)
	}
	if up := path.Dir(at); up != "." {
		return up
	}
	return ""
}

// change takes the lock on the names. Work that was called off while it waited
// must not begin: somebody may have written to the same name since.
func (f *Folder) change(ctx context.Context) (func(), error) {
	f.names.Lock()
	if err := ctx.Err(); err != nil {
		f.names.Unlock()
		return nil, err
	}
	return f.names.Unlock, nil
}

// missing turns "no such file" into "unavailable" when it is the whole folder that is missing.
func (f *Folder) missing(ctx context.Context, err error) error {
	if errors.Is(err, fs.ErrNotExist) {
		if away := f.here(ctx); away != nil {
			return away
		}
	}
	return err
}

func (f *Folder) stat(ctx context.Context, name string) (Entry, error) {
	e, err := f.find(ctx, name)
	if err == nil && e.Dir {
		err = fs.ErrNotExist
	}
	return e, f.missing(ctx, err)
}

// find looks for a name. A file that stepped aside for a newer one, which then
// never came because the agent was killed, gets its name back.
func (f *Folder) find(ctx context.Context, name string) (Entry, error) {
	e, err := f.b.Stat(ctx, name)
	if !errors.Is(err, fs.ErrNotExist) || f.ReadOnly || f.Kind == config.Local {
		return e, err
	}
	if old, err2 := f.b.Stat(ctx, name+oldSuffix); err2 != nil || old.Dir {
		return e, err
	}
	done, err := f.change(ctx)
	if err != nil {
		return Entry{}, err
	}
	defer done()
	return f.bringBack(ctx, name)
}

// bringBack is called with the names locked, so that no newer file is on its way.
func (f *Folder) bringBack(ctx context.Context, name string) (Entry, error) {
	if e, err := f.b.Stat(ctx, name); !errors.Is(err, fs.ErrNotExist) {
		return e, err
	}
	if err := f.b.Rename(ctx, name+oldSuffix, name, false); err != nil {
		return Entry{}, err
	}
	f.stale(name)
	return f.b.Stat(ctx, name)
}

// forgetOld takes away what stepped aside for a file that goes: it must not come back in its place.
func (f *Folder) forgetOld(ctx context.Context, name string) error {
	if f.Kind == config.Local {
		return nil
	}
	if err := f.b.Remove(ctx, name+oldSuffix); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

// Stat says what is known about a file; with sum, its checksum too, for which it may have to be read.
func (f *Folder) Stat(ctx context.Context, name string, sum bool) (*Facts, error) {
	e, err := f.stat(ctx, name)
	if err != nil {
		return nil, err
	}
	sha := f.sums.get(f.Name, name, e)
	if sha == "" && sum && e.Size <= sumAtMost {
		if sha, err = f.hash(ctx, name, e); err != nil {
			return nil, err
		}
	}
	return facts(e, sha), nil
}

// hash reads a file for its checksum, and keeps that when the file stayed the same meanwhile.
func (f *Folder) hash(ctx context.Context, name string, e Entry) (string, error) {
	r, err := f.b.Open(ctx, name)
	if err != nil {
		return "", err
	}
	defer r.Close()
	h := sha256.New()
	if err := copyAt(ctx, h, r, e.Size); err != nil {
		return "", err
	}
	after, err := f.b.Stat(ctx, name)
	if err != nil {
		return "", err
	}
	if after.Size != e.Size || !after.Modified.Equal(e.Modified) {
		return "", channel.Fail(channel.Changed, "the file changed while it was read")
	}
	sha := hex.EncodeToString(h.Sum(nil))
	f.sums.put(f.Name, name, e, sha)
	return sha, nil
}

func copyAt(ctx context.Context, w io.Writer, r io.ReaderAt, size int64) error {
	buf := make([]byte, 1<<20)
	for at := int64(0); at < size; {
		if err := ctx.Err(); err != nil {
			return err
		}
		n, err := r.ReadAt(buf[:min(int64(len(buf)), size-at)], at)
		if n == 0 && err != nil {
			if errors.Is(err, io.EOF) {
				return channel.Fail(channel.Changed, "the file changed while it was read")
			}
			return err
		}
		w.Write(buf[:n])
		at += int64(n)
	}
	return nil
}

// Read returns a piece of a file. With `was`, the file must still be the one those facts describe.
func (f *Folder) Read(ctx context.Context, name string, offset, length int64, was *Facts) (*channel.Bytes, error) {
	if offset < 0 || length < 0 || length > pieceBytes {
		return nil, channel.Fail(channel.Invalid, "that piece is too large")
	}
	same := func(e Entry) error {
		if was != nil && (was.Size != e.Size || was.ModifiedAt != e.Modified.UnixMilli()) {
			return channel.Fail(channel.Changed, "the file changed while it was read")
		}
		return nil
	}
	e, err := f.stat(ctx, name)
	if err == nil {
		err = same(e)
	}
	if err != nil {
		return nil, err
	}
	n := max(0, min(length, e.Size-offset))
	data := make([]byte, n)
	if n > 0 {
		r, err := f.b.Open(ctx, name)
		if err != nil {
			return nil, f.missing(ctx, err)
		}
		defer r.Close()
		got, err := io.ReadFull(io.NewSectionReader(r, offset, n), data)
		if err != nil && int64(got) < n {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				return nil, channel.Fail(channel.Changed, "the file changed while it was read")
			}
			return nil, err
		}
		after, err := f.stat(ctx, name)
		if err != nil {
			return nil, err
		}
		was = facts(e, "")
		if err := same(after); err != nil {
			return nil, err
		}
	}
	return &channel.Bytes{Data: data, Value: facts(e, f.sums.get(f.Name, name, e))}, nil
}

func partName(name, id string) string { return path.Join(parentOf(name), "."+id+partSuffix) }

func newID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func isID(s string) bool {
	b, err := hex.DecodeString(s)
	return err == nil && len(b) == 16 && strings.ToLower(s) == s
}

func (f *Folder) room(ctx context.Context, size int64) error {
	s, err := f.b.Space(ctx)
	// A server that does not say is asked by writing.
	if err == nil && s != nil && s.Free-size < keepFree {
		return channel.Fail(channel.Quota, "the disk is full")
	}
	return nil
}

// Put writes a whole file. It is beside its name until every byte is there and right.
func (f *Folder) Put(ctx context.Context, name string, body io.Reader, size int64, sha string, exclusive bool) (*Facts, error) {
	if err := first(f.writable(), f.here(ctx)); err != nil {
		return nil, err
	}
	if e, err := f.find(ctx, name); err == nil && e.Dir {
		return nil, channel.Fail(channel.Conflict, "there is a folder of that name")
	} else if err == nil && exclusive {
		return nil, fs.ErrExist
	}
	if err := f.room(ctx, size); err != nil {
		return nil, err
	}
	temp := partName(name, newID())
	w, err := f.b.OpenPart(ctx, temp)
	if err != nil {
		return nil, err
	}
	done := false
	defer func() {
		if !done {
			// The work may have been called off; tidying up goes on without it.
			c, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
			defer cancel()
			_ = f.b.Remove(c, temp)
			f.prune(c, name)
		}
	}()
	h := sha256.New()
	n, err := io.Copy(&writerAt{ctx: ctx, w: w}, io.TeeReader(io.LimitReader(body, size+1), h))
	if err == nil {
		err = w.Sync()
	}
	if cerr := w.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return nil, err
	}
	if n != size || hex.EncodeToString(h.Sum(nil)) != sha {
		return nil, channel.Fail(channel.Unavailable, "the bytes did not arrive whole")
	}
	facts, err := f.publish(ctx, temp, name, size, sha, exclusive)
	done = err == nil
	return facts, err
}

func first(errs ...error) error {
	for _, err := range errs {
		if err != nil {
			return err
		}
	}
	return nil
}

func (f *Folder) publish(ctx context.Context, temp, name string, size int64, sha string, exclusive bool) (*Facts, error) {
	done, err := f.change(ctx)
	if err != nil {
		return nil, err
	}
	defer done()
	// The disk may have gone since the first byte, and these be in the empty directory.
	if err := f.here(ctx); err != nil {
		return nil, err
	}
	if err := f.b.Rename(ctx, temp, name, !exclusive); err != nil {
		return nil, f.missing(ctx, err)
	}
	f.stale(name)
	e, err := f.b.Stat(ctx, name)
	if err != nil {
		return nil, err
	}
	if e.Size != size {
		return nil, channel.Fail(channel.Unavailable, "the disk kept another number of bytes than were written")
	}
	f.sums.put(f.Name, name, e, sha)
	return facts(e, sha), nil
}

// writerAt writes one after the other, and stops when the work is called off.
type writerAt struct {
	ctx context.Context
	w   io.WriterAt
	at  int64
}

func (w *writerAt) Write(b []byte) (int, error) {
	if err := w.ctx.Err(); err != nil {
		return 0, err
	}
	n, err := w.w.WriteAt(b, w.at)
	w.at += int64(n)
	return n, err
}

// ── files that arrive in parts ──────────────────────────────────────────────

func (f *Folder) partOf(id string) *part {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.parts[id] == nil {
		f.parts[id] = &part{}
	}
	return f.parts[id]
}

// OpenPart begins a file that arrives in parts.
func (f *Folder) OpenPart(ctx context.Context, name string, size int64) (string, error) {
	if err := first(f.writable(), f.here(ctx), f.room(ctx, size)); err != nil {
		return "", err
	}
	id := newID()
	w, err := f.b.OpenPart(ctx, partName(name, id))
	if err != nil {
		return "", err
	}
	return id, w.Close()
}

// WritePart adds bytes at an offset: at the end of what is there, or over
// something that was sent before.
func (f *Folder) WritePart(ctx context.Context, name, id string, offset int64, data []byte) (int64, error) {
	if err := first(f.writable(), f.here(ctx)); err != nil {
		return 0, err
	}
	p := f.partOf(id)
	p.mu.Lock()
	defer p.mu.Unlock()
	temp := partName(name, id)
	e, err := f.b.Stat(ctx, temp)
	if err != nil {
		return 0, f.missing(ctx, err)
	}
	if offset < 0 || offset > e.Size {
		return 0, channel.Fail(channel.Invalid, "there are bytes missing before these")
	}
	if err := f.room(ctx, int64(len(data))); err != nil {
		return 0, err
	}
	w, err := f.b.OpenPart(ctx, temp)
	if err != nil {
		return 0, err
	}
	// The checksum can only be kept while the bytes come in order.
	if offset == 0 {
		p.h, p.next = sha256.New(), 0
	}
	whole := p.h != nil && p.next == offset
	_, err = w.WriteAt(data, offset)
	end := offset + int64(len(data))
	if err == nil && e.Size > end {
		// What is behind was cut off half way, or is sent again.
		err = w.Truncate(end)
	}
	if err == nil {
		err = w.Sync()
	}
	if cerr := w.Close(); err == nil {
		err = cerr
	}
	if err != nil || !whole {
		p.h = nil
		return end, err
	}
	p.h.Write(data)
	p.next = end
	return end, nil
}

// HeldPart is how much of a file is there. -1: neither the part nor the file.
func (f *Folder) HeldPart(ctx context.Context, name, id string, size int64) (int64, error) {
	e, err := f.b.Stat(ctx, partName(name, id))
	if err == nil {
		return e.Size, nil
	}
	if !errors.Is(err, fs.ErrNotExist) {
		return 0, err
	}
	e, err = f.stat(ctx, name)
	if err == nil && e.Size == size {
		return size, nil
	}
	if err == nil || errors.Is(err, fs.ErrNotExist) {
		return -1, nil
	}
	return 0, err
}

// FinishPart gives a file its name once all of it is there. sha may be empty
// when PixelRoll does not know it; the answer has it. Safe to ask twice.
func (f *Folder) FinishPart(ctx context.Context, name, id string, size int64, sha string, exclusive bool) (*Facts, error) {
	if err := first(f.writable(), f.here(ctx)); err != nil {
		return nil, err
	}
	p := f.partOf(id)
	p.mu.Lock()
	defer p.mu.Unlock()
	temp := partName(name, id)
	e, err := f.b.Stat(ctx, temp)
	if errors.Is(err, fs.ErrNotExist) {
		done, err := f.Stat(ctx, name, true)
		if err != nil {
			return nil, err
		}
		if done.Size != size || (sha != "" && done.SHA256 != "" && done.SHA256 != sha) {
			return nil, fs.ErrNotExist
		}
		return done, nil
	}
	if err != nil {
		return nil, err
	}
	if e.Size != size {
		return nil, channel.Fail(channel.Invalid, "the file is not whole yet")
	}
	var have string
	if p.h != nil && p.next == size {
		have = hex.EncodeToString(p.h.Sum(nil))
	} else {
		r, err := f.b.Open(ctx, temp)
		if err != nil {
			return nil, err
		}
		h := sha256.New()
		err = copyAt(ctx, h, r, size)
		r.Close()
		if err != nil {
			return nil, err
		}
		have = hex.EncodeToString(h.Sum(nil))
	}
	if sha != "" && have != sha {
		return nil, channel.Fail(channel.Conflict, "the bytes that arrived are not the file's")
	}
	out, err := f.publish(ctx, temp, name, size, have, exclusive)
	if err == nil {
		f.mu.Lock()
		delete(f.parts, id)
		f.mu.Unlock()
	}
	return out, err
}

// DropPart takes away what was sent of a file. Safe to ask twice.
func (f *Folder) DropPart(ctx context.Context, name, id string) error {
	if err := first(f.writable(), f.here(ctx)); err != nil {
		return err
	}
	f.mu.Lock()
	delete(f.parts, id)
	f.mu.Unlock()
	err := f.b.Remove(ctx, partName(name, id))
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	f.prune(ctx, name)
	return nil
}

// ── names ───────────────────────────────────────────────────────────────────

// Delete takes a file away. One that is not there is no error.
func (f *Folder) Delete(ctx context.Context, name string) error {
	if err := first(f.writable(), f.here(ctx)); err != nil {
		return err
	}
	done, err := f.change(ctx)
	if err != nil {
		return err
	}
	defer done()
	if err := f.forgetOld(ctx, name); err != nil {
		return err
	}
	e, err := f.b.Stat(ctx, name)
	if errors.Is(err, fs.ErrNotExist) || (err == nil && e.Dir) {
		return f.here(ctx)
	}
	if err == nil {
		err = f.b.Remove(ctx, name)
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	f.sums.forget(f.Name, name)
	f.stale(name)
	f.prune(ctx, name)
	return nil
}

// Move gives a file another name. It never takes the place of a different
// file, and asked again after it was cut off, it finishes.
func (f *Folder) Move(ctx context.Context, from, to string) (*Facts, error) {
	if err := first(f.writable(), f.here(ctx)); err != nil {
		return nil, err
	}
	// Before the names are locked: it may have to come back first.
	if _, err := f.stat(ctx, from); err != nil {
		return nil, err
	}
	done, err := f.change(ctx)
	if err != nil {
		return nil, err
	}
	defer done()
	e, err := f.b.Stat(ctx, from)
	if err != nil {
		return nil, err
	}
	sha := f.sums.get(f.Name, from, e)
	if from == to {
		return facts(e, sha), nil
	}
	if err := f.forgetOld(ctx, from); err != nil {
		return nil, err
	}
	if err := f.b.Rename(ctx, from, to, false); err != nil {
		return nil, err
	}
	f.stale(from)
	f.stale(to)
	f.sums.forget(f.Name, from)
	f.prune(ctx, from)
	e, err = f.b.Stat(ctx, to)
	if err != nil {
		return nil, err
	}
	if sha != "" {
		f.sums.put(f.Name, to, e, sha)
	}
	return facts(e, sha), nil
}

// prune removes folders of PixelRoll's own that are empty now.
func (f *Folder) prune(ctx context.Context, name string) {
	for dir := parentOf(name); strings.Contains("/"+dir+"/", "/.pixelroll/"); dir = parentOf(dir) {
		// The storage refuses to remove a folder with something in it.
		all, err := f.b.List(ctx, dir)
		if err != nil || len(all) > 0 || f.b.Remove(ctx, dir) != nil {
			return
		}
	}
}

// Page is a part of a folder's listing.
type Page struct {
	Entries []PageEntry `json:"entries"`
	Cursor  *string     `json:"cursor"`
}

// PageEntry is a file in it.
type PageEntry struct {
	Path string `json:"path"`
	Facts
}

func (f *Folder) stale(name string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for d := parentOf(name); ; d = parentOf(d) {
		delete(f.listings, d)
		if d == "." {
			return
		}
	}
}

// ls lists one directory in order, and keeps it a moment for the next page.
func (f *Folder) ls(ctx context.Context, dir string) ([]Entry, error) {
	f.mu.Lock()
	l, ok := f.listings[dir]
	f.mu.Unlock()
	if ok && time.Since(l.at) < 30*time.Second {
		return l.entries, nil
	}
	all, err := f.b.List(ctx, dir)
	if err != nil {
		return nil, err
	}
	there := map[string]bool{}
	for _, e := range all {
		there[e.Name] = true
	}
	for i, e := range all {
		name, aside := strings.CutSuffix(e.Name, oldSuffix)
		if aside && !e.Dir && !there[name] && usable(name, windowsNames(f.Kind)) {
			if back, err := f.find(ctx, path.Join(dir, name)); err == nil {
				all[i] = back
			}
		}
	}
	out := all[:0]
	for _, e := range all {
		if !hidden(e.Name) && usable(e.Name, windowsNames(f.Kind)) {
			out = append(out, e)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.listings) > 64 {
		clear(f.listings)
	}
	f.listings[dir] = listing{time.Now(), out}
	return out, nil
}

// errFull ends a walk whose page is full.
var errFull = errors.New("the page is full")

// List returns the files whose names begin with prefix, in order, from the one after cursor.
func (f *Folder) List(ctx context.Context, prefix, cursor string, limit int) (*Page, error) {
	page := &Page{Entries: []PageEntry{}}
	limit = max(1, min(limit, maxPage))
	start := "."
	if i := strings.LastIndex(prefix, "/"); i >= 0 {
		start = prefix[:i]
		if _, err := f.clean(start); err != nil {
			return nil, err
		}
	}
	if start != "." {
		if e, err := f.b.Stat(ctx, start); errors.Is(err, fs.ErrNotExist) || (err == nil && !e.Dir) {
			return page, f.here(ctx)
		}
	}
	size := 0
	var walk func(dir string) error
	walk = func(dir string) error {
		all, err := f.ls(ctx, dir)
		if err != nil {
			return err
		}
		for _, e := range all {
			if err := ctx.Err(); err != nil {
				return err
			}
			name := path.Join(dir, e.Name)
			if len(name) > 3072 {
				continue
			}
			if e.Dir {
				if under(name, prefix) && !passed(name, cursor) {
					if err := walk(name); err != nil {
						// A folder that went or may not be read hides its own files and no others.
						if errors.Is(err, fs.ErrNotExist) || errors.Is(err, fs.ErrPermission) {
							continue
						}
						return err
					}
				}
				continue
			}
			if !strings.HasPrefix(name, prefix) || (cursor != "" && !after(name, cursor)) {
				continue
			}
			// The answer has to fit in one message.
			if len(page.Entries) == limit || size > 512<<10 {
				return errFull
			}
			size += len(name) + 160
			page.Entries = append(page.Entries, PageEntry{name, *facts(e, f.sums.get(f.Name, name, e))})
		}
		return nil
	}
	err := walk(start)
	// An empty mount point lists well: what was not met is only missing if the disk is there.
	if errors.Is(err, errFull) {
		c := page.Entries[len(page.Entries)-1].Path
		page.Cursor = &c
		err = nil
	}
	if err == nil || errors.Is(err, fs.ErrNotExist) {
		err = f.here(ctx)
	}
	if err != nil {
		return nil, err
	}
	return page, nil
}

// under says whether files in dir can have the prefix.
func under(dir, prefix string) bool {
	return strings.HasPrefix(dir+"/", prefix) || strings.HasPrefix(prefix, dir+"/")
}

// after orders names as the walk meets them: folder by folder.
func after(name, cursor string) bool {
	a, b := strings.Split(name, "/"), strings.Split(cursor, "/")
	for i := 0; i < len(a) && i < len(b); i++ {
		if a[i] != b[i] {
			return a[i] > b[i]
		}
	}
	return len(a) > len(b)
}

// passed says whether all of dir comes before the cursor.
func passed(dir, cursor string) bool {
	return cursor != "" && !strings.HasPrefix(cursor, dir+"/") && !after(dir, cursor)
}

// IDs says which folder this is, and which of PixelRoll's it is in.
func (f *Folder) IDs() []string {
	if f.ID == "" {
		return append([]string{}, f.Above...)
	}
	return append([]string{f.ID}, f.Above...)
}

// Quota is the disk's size and what is used of it, by anyone; nil when the storage does not say.
func (f *Folder) Quota(ctx context.Context) (map[string]int64, error) {
	if err := f.here(ctx); err != nil {
		return nil, err
	}
	s, err := f.b.Space(ctx)
	if err != nil || s == nil || s.Total <= 0 {
		return nil, err
	}
	return map[string]int64{"totalBytes": s.Total, "usedBytes": max(0, s.Total-s.Free)}, nil
}

// Check tries what PixelRoll will do, for the person who adds a folder.
func (f *Folder) Check(ctx context.Context) error {
	if f.ReadOnly {
		_, err := f.List(ctx, "", "", 1)
		return err
	}
	const name = ".pixelroll/agent-check"
	body := newID()
	h := sha256.Sum256([]byte(body))
	if _, err := f.Put(ctx, name, strings.NewReader(body), int64(len(body)), hex.EncodeToString(h[:]), false); err != nil {
		return err
	}
	got, err := f.Read(ctx, name, 0, pieceBytes, nil)
	if err == nil && string(got.Data) != body {
		err = errors.New("the folder gave back other bytes than were written")
	}
	return errors.Join(err, f.Delete(ctx, name))
}

// Empty says whether there are files in it already.
func (f *Folder) Empty(ctx context.Context) (bool, error) {
	all, err := f.b.List(ctx, ".")
	for _, e := range all {
		if !hidden(e.Name) && e.Name != ".pixelroll" {
			return false, err
		}
	}
	return err == nil, err
}

// sweep takes away parts of files that nobody will go on with. Files of one
// request are gone when it ends, unless the agent was killed.
func (f *Folder) sweep(ctx context.Context, dir string) {
	if f.ReadOnly || f.here(ctx) != nil {
		return
	}
	all, err := f.b.List(ctx, dir)
	if err != nil {
		return
	}
	for _, e := range all {
		name := path.Join(dir, e.Name)
		if ctx.Err() != nil {
			return
		}
		if e.Dir {
			if !hidden(e.Name) {
				f.sweep(ctx, name)
			}
		} else if strings.HasPrefix(e.Name, ".") && strings.HasSuffix(e.Name, partSuffix) && isID(e.Name[1:len(e.Name)-len(partSuffix)]) && time.Since(e.Modified) > partsFor {
			_ = f.b.Remove(ctx, name)
		} else if real, aside := strings.CutSuffix(name, oldSuffix); aside && f.Kind != config.Local {
			if done, err := f.change(ctx); err == nil {
				if _, err := f.bringBack(ctx, real); err == nil {
					_ = f.forgetOld(ctx, real)
				}
				done()
			}
		}
	}
}
