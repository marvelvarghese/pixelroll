package folder

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"os"
	"path"
	"strings"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/channel"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

// sftpDir is a folder on an SSH server. The server's key must be the one the
// user confirmed; links are looked for on the server, which resolves them.
type sftpDir struct {
	base  string
	c     *dialed[*sftpConn]
	links linkless
}

type sftpConn struct {
	ssh  *ssh.Client
	sftp *sftp.Client
}

// errHostKey stops the connection before anything secret is sent.
var errHostKey = channel.Fail(channel.Unavailable, "the SFTP server's key is not the one confirmed when the folder was added")

func newSFTP(f config.Folder) (*sftpDir, error) {
	key, err := parseHostKey(f.HostKey)
	if err != nil {
		return nil, err
	}
	dial := func(ctx context.Context) (*sftpConn, error) {
		// The key file is read each time, so that a new one needs no restart.
		auth, err := authOf(f)
		if err != nil {
			return nil, err
		}
		algorithms := []string{key.Type()}
		if key.Type() == ssh.KeyAlgoRSA {
			algorithms = []string{ssh.KeyAlgoRSASHA512, ssh.KeyAlgoRSASHA256}
		}
		client, err := sshDial(ctx, f.Host, &ssh.ClientConfig{
			User: f.User, Auth: auth, HostKeyAlgorithms: algorithms, Timeout: dialTimeout,
			HostKeyCallback: func(_ string, _ net.Addr, k ssh.PublicKey) error {
				if !bytes.Equal(k.Marshal(), key.Marshal()) {
					return errHostKey
				}
				return nil
			},
		})
		if err != nil {
			return nil, signIn(err)
		}
		c, err := sftp.NewClient(client, sftp.UseConcurrentWrites(true), sftp.UseConcurrentReads(true))
		if err != nil {
			client.Close()
			return nil, err
		}
		if _, err := c.Stat(path.Clean(f.Path)); err != nil {
			client.Close()
			return nil, away(err)
		}
		return &sftpConn{client, c}, nil
	}
	return &sftpDir{base: path.Clean(f.Path), c: &dialed[*sftpConn]{dial: dial, close: func(c *sftpConn) { c.sftp.Close(); c.ssh.Close() }}}, nil
}

func signIn(err error) error {
	var e *channel.Error
	switch {
	case errors.As(err, &e):
		return e
	case strings.Contains(err.Error(), "no common algorithm for host key"):
		return errHostKey
	case strings.Contains(err.Error(), "unable to authenticate"):
		return channel.Fail(channel.Unavailable, "the server at home refused the agent's sign-in")
	}
	return err
}

func authOf(f config.Folder) ([]ssh.AuthMethod, error) {
	var out []ssh.AuthMethod
	if f.KeyFile != "" {
		b, err := os.ReadFile(f.KeyFile)
		if err != nil {
			return nil, channel.Fail(channel.Unavailable, "the agent cannot read its key file")
		}
		var s ssh.Signer
		if f.Password != "" {
			s, err = ssh.ParsePrivateKeyWithPassphrase(b, []byte(f.Password))
		} else {
			s, err = ssh.ParsePrivateKey(b)
		}
		if err != nil {
			return nil, channel.Fail(channel.Unavailable, "the agent cannot use its key file")
		}
		return append(out, ssh.PublicKeys(s)), nil
	}
	if f.Password != "" {
		out = append(out, ssh.Password(f.Password), ssh.KeyboardInteractive(func(_, _ string, questions []string, _ []bool) ([]string, error) {
			// Only the one question that a password server asks.
			if len(questions) > 1 {
				return nil, errors.New("the server asks for more than a password")
			}
			return []string{f.Password}[:len(questions)], nil
		}))
	}
	return out, nil
}

func sshDial(ctx context.Context, address string, c *ssh.ClientConfig) (*ssh.Client, error) {
	conn, err := tcp(ctx, address)
	if err != nil {
		return nil, err
	}
	// The handshake knows no context.
	_ = conn.SetDeadline(time.Now().Add(dialTimeout))
	sc, chans, reqs, err := ssh.NewClientConn(conn, address, c)
	if err != nil {
		conn.Close()
		return nil, err
	}
	_ = conn.SetDeadline(time.Time{})
	client := ssh.NewClient(sc, chans, reqs)
	go keepAlive(client)
	return client, nil
}

// keepAlive closes a connection whose other end does not answer, which ends everything that waits on it.
func keepAlive(c *ssh.Client) {
	for {
		time.Sleep(20 * time.Second)
		done := make(chan error, 1)
		go func() {
			_, _, err := c.SendRequest("keepalive@openssh.com", true, nil)
			done <- err
		}()
		select {
		case err := <-done:
			if err != nil {
				c.Close()
				return
			}
		case <-time.After(20 * time.Second):
			c.Close()
			return
		}
	}
}

func parseHostKey(s string) (ssh.PublicKey, error) {
	fields := strings.Fields(s)
	if len(fields) < 2 {
		return nil, errors.New("the server's key cannot be read")
	}
	b, err := base64.StdEncoding.DecodeString(fields[1])
	if err != nil {
		return nil, errors.New("the server's key cannot be read")
	}
	return ssh.ParsePublicKey(b)
}

// HostKey asks an SSH server for its key, for the user to confirm. Nothing else is sent.
func HostKey(ctx context.Context, address string) (line, fingerprint string, err error) {
	var key ssh.PublicKey
	got := errors.New("got it")
	_, err = sshDial(ctx, address, &ssh.ClientConfig{User: "pixelroll", Timeout: dialTimeout, HostKeyCallback: func(_ string, _ net.Addr, k ssh.PublicKey) error {
		key = k
		return got
	}})
	if key == nil {
		return "", "", fmt.Errorf("no answer from an SSH server at %s: %w", address, err)
	}
	return strings.TrimSpace(string(ssh.MarshalAuthorizedKey(key))), ssh.FingerprintSHA256(key), nil
}

func within[R any](ctx context.Context, s *sftpDir, work func(c *sftpConn) (R, error)) (R, error) {
	type answer struct {
		r   R
		err error
	}
	return use(ctx, s.c, func(c *sftpConn) (R, error) {
		// The library knows no context, and the connection is shared, so work that is
		// called off is left to end by itself. keepAlive ends it if the server is gone.
		// Changes to names are not called off (toTheEnd).
		done := make(chan answer, 1)
		go func() {
			r, err := work(c)
			done <- answer{r, err}
		}()
		select {
		case a := <-done:
			return a.r, a.err
		case <-ctx.Done():
			go func() {
				if a := <-done; a.err == nil {
					if f, ok := any(a.r).(File); ok {
						f.Close()
					}
				}
			}()
			var none R
			return none, ctx.Err()
		}
	})
}

// place is where a name is on the server, once it is known that no link leads there.
func (s *sftpDir) place(c *sftpConn, name string) (string, error) {
	err := s.links.check(name, func(n string) (fs.FileInfo, error) { return c.sftp.Lstat(path.Join(s.base, n)) })
	return path.Join(s.base, name), err
}

// folders makes the folders a file will be in, one after the other, through no link.
func (s *sftpDir) folders(c *sftpConn, dir string) error {
	if dir == "." {
		return nil
	}
	at := s.base
	for _, part := range strings.Split(dir, "/") {
		at = path.Join(at, part)
		st, err := c.sftp.Lstat(at)
		if errors.Is(err, fs.ErrNotExist) {
			if err = c.sftp.Mkdir(at); err != nil {
				// Somebody else may have made it meanwhile.
				if st, err2 := c.sftp.Lstat(at); err2 != nil || !st.IsDir() {
					return err
				}
			}
			continue
		}
		if err != nil {
			return err
		}
		if st.Mode()&fs.ModeSymlink != 0 {
			return ErrLink
		}
		if !st.IsDir() {
			return channel.Fail(channel.Conflict, "there is a file where a folder is needed")
		}
	}
	return nil
}

func (s *sftpDir) Stat(ctx context.Context, name string) (Entry, error) {
	return within(ctx, s, func(c *sftpConn) (Entry, error) {
		at, err := s.place(c, name)
		if err != nil {
			return Entry{}, err
		}
		st, err := c.sftp.Lstat(at)
		if err != nil {
			return Entry{}, err
		}
		if !st.IsDir() && !st.Mode().IsRegular() {
			return Entry{}, channel.Fail(channel.Refused, "that is not an ordinary file")
		}
		return entry(st), nil
	})
}

func (s *sftpDir) List(ctx context.Context, dir string) ([]Entry, error) {
	return within(ctx, s, func(c *sftpConn) ([]Entry, error) {
		at, err := s.place(c, dir)
		if err != nil {
			return nil, err
		}
		items, err := c.sftp.ReadDir(at)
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

// sftpFile is safe to sync on servers that have no way to.
type sftpFile struct {
	*sftp.File
	fsync bool
}

func (f sftpFile) Sync() error {
	if !f.fsync {
		return nil
	}
	return f.File.Sync()
}

func (s *sftpDir) file(c *sftpConn, at string, flags int) (File, error) {
	f, err := c.sftp.OpenFile(at, flags)
	if err != nil {
		return nil, err
	}
	_, ok := c.sftp.HasExtension("fsync@openssh.com")
	return sftpFile{f, ok}, nil
}

func (s *sftpDir) Open(ctx context.Context, name string) (File, error) {
	if e, err := s.Stat(ctx, name); err != nil || e.Dir {
		return nil, errors.Join(err, notFile(e))
	}
	return within(ctx, s, func(c *sftpConn) (File, error) {
		at, err := s.place(c, name)
		if err != nil {
			return nil, err
		}
		return s.file(c, at, os.O_RDONLY)
	})
}

func notFile(e Entry) error {
	if e.Dir {
		return fs.ErrNotExist
	}
	return nil
}

func (s *sftpDir) OpenPart(ctx context.Context, name string) (File, error) {
	return within(ctx, s, func(c *sftpConn) (File, error) {
		if err := s.folders(c, path.Dir(name)); err != nil {
			return nil, err
		}
		at, err := s.place(c, name)
		if err != nil {
			return nil, err
		}
		return s.file(c, at, os.O_RDWR|os.O_CREATE)
	})
}

func (s *sftpDir) Rename(ctx context.Context, from, to string, replace bool) error {
	ctx, cancel, err := toTheEnd(ctx)
	if err != nil {
		return err
	}
	defer cancel()
	_, err = within(ctx, s, func(c *sftpConn) (struct{}, error) {
		none := struct{}{}
		if err := s.folders(c, path.Dir(to)); err != nil {
			return none, err
		}
		a, err := s.place(c, from)
		if err != nil {
			return none, err
		}
		b, err := s.place(c, to)
		if err != nil {
			return none, err
		}
		if _, ok := c.sftp.HasExtension("posix-rename@openssh.com"); ok && replace {
			return none, c.sftp.PosixRename(a, b)
		}
		if !replace {
			// The protocol says that this fails when the name is taken; not every server knows.
			if _, err := c.sftp.Lstat(b); err == nil {
				return none, fs.ErrExist
			}
		}
		err = c.sftp.Rename(a, b)
		if err == nil {
			return none, nil
		}
		if _, there := c.sftp.Lstat(b); there != nil {
			return none, err
		}
		if !replace {
			return none, fs.ErrExist
		}
		// Plain SFTP does not rename over a file: the old one steps aside first.
		aside := b + oldSuffix
		_ = c.sftp.Remove(aside)
		if err := c.sftp.Rename(b, aside); err != nil {
			return none, err
		}
		if err := c.sftp.Rename(a, b); err != nil {
			_ = c.sftp.Rename(aside, b)
			return none, err
		}
		_ = c.sftp.Remove(aside)
		return none, nil
	})
	return err
}

func (s *sftpDir) Remove(ctx context.Context, name string) error {
	ctx, cancel, err := toTheEnd(ctx)
	if err != nil {
		return err
	}
	defer cancel()
	_, err = within(ctx, s, func(c *sftpConn) (struct{}, error) {
		at, err := s.place(c, name)
		if err != nil {
			return struct{}{}, err
		}
		return struct{}{}, c.sftp.Remove(at)
	})
	return err
}

func (s *sftpDir) Space(ctx context.Context) (*Space, error) {
	return within(ctx, s, func(c *sftpConn) (*Space, error) {
		if _, ok := c.sftp.HasExtension("statvfs@openssh.com"); !ok {
			return nil, nil
		}
		v, err := c.sftp.StatVFS(s.base)
		if err != nil {
			return nil, err
		}
		return &Space{Total: int64(v.TotalSpace()), Free: int64(v.Bavail * v.Frsize)}, nil
	})
}

func (s *sftpDir) Close() error { s.c.end(); return nil }
