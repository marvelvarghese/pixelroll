package folder

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path"
	"time"

	"github.com/hirochachacha/go-smb2"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/channel"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

// smbShare is a folder on a share. The password is used here and goes nowhere
// else: the protocol sends only a proof that the agent has it.
//
// Links on a share are the server's business: it either resolves them itself,
// by its own rules, or shows them as links, which are then refused here.
type smbShare struct {
	base  string
	c     *dialed[*smbConn]
	links linkless
}

type smbConn struct {
	session *smb2.Session
	share   *smb2.Share
}

func newSMB(f config.Folder) *smbShare {
	dial := func(ctx context.Context) (*smbConn, error) {
		conn, err := tcp(ctx, f.Host)
		if err != nil {
			return nil, err
		}
		d := &smb2.Dialer{Initiator: &smb2.NTLMInitiator{User: f.User, Password: f.Password, Domain: f.Domain}}
		s, err := d.DialContext(ctx, conn)
		if err != nil {
			conn.Close()
			return nil, noEntry(err)
		}
		share, err := s.Mount(f.Share)
		if err != nil {
			_ = s.Logoff()
			return nil, noEntry(err)
		}
		return &smbConn{s, share}, nil
	}
	return &smbShare{base: path.Clean("/" + f.Path)[1:], c: &dialed[*smbConn]{dial: dial, close: func(c *smbConn) {
		_ = c.share.Umount()
		_ = c.session.Logoff()
	}}}
}

// noEntry says that the server let nobody in; its files have nothing to do with it.
func noEntry(err error) error {
	var r *smb2.ResponseError
	if errors.As(err, &r) || errors.Is(err, fs.ErrPermission) || errors.Is(err, fs.ErrNotExist) {
		return channel.Fail(channel.Unavailable, "the server at home refused the agent's sign-in or has no such share")
	}
	return err
}

func (s *smbShare) at(name string) string { return path.Join(s.base, name) }

func with[R any](ctx context.Context, s *smbShare, name string, work func(*smb2.Share, string) (R, error)) (R, error) {
	return use(ctx, s.c, func(c *smbConn) (R, error) {
		sh := c.share.WithContext(ctx)
		if err := s.links.check(name, func(n string) (fs.FileInfo, error) { return sh.Lstat(s.at(n)) }); err != nil {
			var none R
			return none, err
		}
		full := s.at(name)
		return work(sh, full)
	})
}

func (s *smbShare) Stat(ctx context.Context, name string) (Entry, error) {
	return with(ctx, s, name, func(sh *smb2.Share, full string) (Entry, error) {
		st, err := sh.Stat(full)
		if err != nil {
			return Entry{}, err
		}
		return entry(st), nil
	})
}

func (s *smbShare) List(ctx context.Context, dir string) ([]Entry, error) {
	return with(ctx, s, dir, func(sh *smb2.Share, full string) ([]Entry, error) {
		items, err := sh.ReadDir(full)
		if err != nil {
			return nil, err
		}
		out := make([]Entry, 0, len(items))
		for _, st := range items {
			if st.IsDir() || st.Mode().IsRegular() {
				out = append(out, entry(st))
			}
		}
		return out, nil
	})
}

func (s *smbShare) Open(ctx context.Context, name string) (File, error) {
	return with(ctx, s, name, func(sh *smb2.Share, full string) (File, error) { return sh.Open(full) })
}

func (s *smbShare) OpenPart(ctx context.Context, name string) (File, error) {
	return with(ctx, s, name, func(sh *smb2.Share, full string) (File, error) {
		if err := mkdirs(sh, path.Dir(full)); err != nil {
			return nil, err
		}
		// Work that is called off still has to close its file, or it cannot be removed.
		return sh.WithContext(outlive(ctx, 15*time.Second)).OpenFile(full, os.O_RDWR|os.O_CREATE, 0o644)
	})
}

// outlive is ctx, ending a little later.
func outlive(ctx context.Context, grace time.Duration) context.Context {
	longer, cancel := context.WithCancel(context.WithoutCancel(ctx))
	context.AfterFunc(ctx, func() { time.AfterFunc(grace, cancel) })
	return longer
}

func mkdirs(sh *smb2.Share, dir string) error {
	if dir == "." {
		return nil
	}
	return sh.MkdirAll(dir, 0o755)
}

func (s *smbShare) Rename(ctx context.Context, from, to string, replace bool) error {
	ctx, cancel, err := toTheEnd(ctx)
	if err != nil {
		return err
	}
	defer cancel()
	_, err = with(ctx, s, to, func(sh *smb2.Share, full string) (struct{}, error) {
		none := struct{}{}
		if err := mkdirs(sh, path.Dir(full)); err != nil {
			return none, err
		}
		err := sh.Rename(s.at(from), full)
		if err == nil {
			return none, nil
		}
		if _, there := sh.Lstat(full); there != nil {
			return none, err
		}
		if !replace {
			return none, fs.ErrExist
		}
		// This protocol library does not rename over a file, so the old one steps
		// aside first, and comes back if the new one cannot take its place.
		aside := full + oldSuffix
		_ = sh.Remove(aside)
		if err := sh.Rename(full, aside); err != nil {
			return none, err
		}
		if err := sh.Rename(s.at(from), full); err != nil {
			_ = sh.Rename(aside, full)
			return none, err
		}
		_ = sh.Remove(aside)
		return none, nil
	})
	return err
}

func (s *smbShare) Remove(ctx context.Context, name string) error {
	ctx, cancel, err := toTheEnd(ctx)
	if err != nil {
		return err
	}
	defer cancel()
	_, err = with(ctx, s, name, func(sh *smb2.Share, full string) (struct{}, error) { return struct{}{}, sh.Remove(full) })
	return err
}

func (s *smbShare) Space(ctx context.Context) (*Space, error) {
	return with(ctx, s, ".", func(sh *smb2.Share, full string) (*Space, error) {
		f, err := sh.Statfs(full)
		if err != nil {
			return nil, err
		}
		// What the library calls these are the bytes in a sector and the sectors in a unit.
		unit := int64(f.BlockSize() * f.FragmentSize())
		return &Space{Total: int64(f.TotalBlockCount()) * unit, Free: int64(f.AvailableBlockCount()) * unit}, nil
	})
}

func (s *smbShare) Close() error { s.c.end(); return nil }
