package folder

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"time"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/channel"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

// Set is all the user's folders.
type Set struct {
	folders map[string]*Folder
	sums    *sums
}

// NewSet opens the folders of a configuration. None is connected to yet.
func NewSet(d config.Dir, folders []config.Folder) (*Set, error) {
	s := &Set{folders: map[string]*Folder{}, sums: openSums(d)}
	for _, c := range folders {
		f, err := newFolder(c, s.sums)
		if err != nil {
			s.Close()
			return nil, err
		}
		s.folders[c.Name] = f
	}
	return s, nil
}

// Get returns a folder by its name.
func (s *Set) Get(name string) *Folder { return s.folders[name] }

// Close ends all connections.
func (s *Set) Close() {
	for _, f := range s.folders {
		f.b.Close()
	}
	s.sums.close()
}

// Sweep looks once a day for what an interrupted agent left behind.
func (s *Set) Sweep(ctx context.Context) {
	for wait := 10 * time.Minute; ; wait = 24 * time.Hour {
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		for _, f := range s.folders {
			f.sweep(ctx, ".")
		}
	}
}

// args are the arguments of every kind of work on a folder.
type args struct {
	Folder string `json:"folder"`
	Path   string `json:"path"`
	To     string `json:"to"`
	Sum    bool   `json:"sum"`
	Offset int64  `json:"offset"`
	Length int64  `json:"length"`
	Was    *Facts `json:"was"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
	Part   string `json:"part"`
	Prefix string `json:"prefix"`
	Cursor string `json:"cursor"`
	Limit  int    `json:"limit"`
	// Exclusive: only if nothing has the name.
	Exclusive bool `json:"exclusive"`
}

type empty struct{}

// Register lets PixelRoll ask for work on the folders. This is all it can ask.
func (s *Set) Register(c *channel.Client) {
	// named: the work is on one file, whose name is checked here for all.
	handle := func(op string, named bool, do func(ctx context.Context, f *Folder, a *args, w *channel.Work) (any, error)) {
		c.Handle(op, func(ctx context.Context, w *channel.Work) (any, error) {
			var a args
			if err := w.Read(&a); err != nil {
				return nil, err
			}
			f := s.folders[a.Folder]
			if f == nil {
				return nil, channel.Fail(channel.Unavailable, "the agent's user does not offer that folder now")
			}
			if named {
				if _, err := f.clean(a.Path); err != nil {
					return nil, err
				}
			}
			v, err := do(ctx, f, &a, w)
			if err != nil {
				return nil, outward(err)
			}
			return v, nil
		})
	}
	part := func(a *args) error {
		if !isID(a.Part) {
			return channel.Fail(channel.Invalid, "there is no such upload")
		}
		return nil
	}

	handle("file.stat", true, func(ctx context.Context, f *Folder, a *args, _ *channel.Work) (any, error) {
		return f.Stat(ctx, a.Path, a.Sum)
	})
	handle("file.list", false, func(ctx context.Context, f *Folder, a *args, _ *channel.Work) (any, error) {
		return f.List(ctx, a.Prefix, a.Cursor, a.Limit)
	})
	handle("file.read", true, func(ctx context.Context, f *Folder, a *args, _ *channel.Work) (any, error) {
		return f.Read(ctx, a.Path, a.Offset, a.Length, a.Was)
	})
	handle("file.put", true, func(ctx context.Context, f *Folder, a *args, w *channel.Work) (any, error) {
		// Asked before the bytes are fetched.
		if err := f.writable(); err != nil {
			return nil, err
		}
		body, n, err := w.Fetch(ctx)
		if err != nil {
			return nil, err
		}
		defer body.Close()
		return f.Put(ctx, a.Path, body, n, a.SHA256, a.Exclusive)
	})
	handle("file.delete", true, func(ctx context.Context, f *Folder, a *args, _ *channel.Work) (any, error) {
		return empty{}, f.Delete(ctx, a.Path)
	})
	handle("file.move", true, func(ctx context.Context, f *Folder, a *args, _ *channel.Work) (any, error) {
		if _, err := f.clean(a.To); err != nil {
			return nil, err
		}
		return f.Move(ctx, a.Path, a.To)
	})
	handle("part.open", true, func(ctx context.Context, f *Folder, a *args, _ *channel.Work) (any, error) {
		id, err := f.OpenPart(ctx, a.Path, a.Size)
		return map[string]string{"part": id}, err
	})
	handle("part.write", true, func(ctx context.Context, f *Folder, a *args, w *channel.Work) (any, error) {
		if err := part(a); err != nil {
			return nil, err
		}
		body, n, err := w.Fetch(ctx)
		if err != nil {
			return nil, err
		}
		defer body.Close()
		if n > 4*pieceBytes {
			return nil, channel.Fail(channel.Invalid, "that piece is too large")
		}
		data := make([]byte, n)
		if _, err := io.ReadFull(body, data); err != nil {
			return nil, channel.Fail(channel.Unavailable, "the bytes did not arrive whole")
		}
		if h := sha256.Sum256(data); hex.EncodeToString(h[:]) != a.SHA256 {
			return nil, channel.Fail(channel.Unavailable, "the bytes did not arrive whole")
		}
		held, err := f.WritePart(ctx, a.Path, a.Part, a.Offset, data)
		return map[string]int64{"held": held}, err
	})
	handle("part.held", true, func(ctx context.Context, f *Folder, a *args, _ *channel.Work) (any, error) {
		if err := part(a); err != nil {
			return nil, err
		}
		held, err := f.HeldPart(ctx, a.Path, a.Part, a.Size)
		return map[string]int64{"held": held}, err
	})
	handle("part.finish", true, func(ctx context.Context, f *Folder, a *args, _ *channel.Work) (any, error) {
		if err := part(a); err != nil {
			return nil, err
		}
		return f.FinishPart(ctx, a.Path, a.Part, a.Size, a.SHA256, a.Exclusive)
	})
	handle("part.drop", true, func(ctx context.Context, f *Folder, a *args, _ *channel.Work) (any, error) {
		if err := part(a); err != nil {
			return nil, err
		}
		return empty{}, f.DropPart(ctx, a.Path, a.Part)
	})
	handle("folder.quota", false, func(ctx context.Context, f *Folder, _ *args, _ *channel.Work) (any, error) {
		q, err := f.Quota(ctx)
		if err != nil {
			return nil, err
		}
		said := map[string]any{"ids": f.IDs()}
		for k, v := range q {
			said[k] = v
		}
		return said, nil
	})
}
