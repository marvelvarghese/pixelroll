package folder

import (
	"context"
	"errors"
	"io/fs"
	"net"
	"path"
	"strings"
	"sync"
	"time"
)

// dialed keeps one connection to a server on the home network, and makes
// another when it broke. A NAS that sleeps or restarts drops them.
type dialed[T comparable] struct {
	dial  func(ctx context.Context) (T, error)
	close func(T)

	mu   sync.Mutex
	open bool
	conn T
}

const dialTimeout = 20 * time.Second

func (d *dialed[T]) get(ctx context.Context) (c T, fresh bool, err error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.open {
		return d.conn, false, nil
	}
	ctx, cancel := context.WithTimeout(ctx, dialTimeout)
	defer cancel()
	if c, err = d.dial(ctx); err != nil {
		return c, false, err
	}
	d.conn, d.open = c, true
	return c, true, nil
}

// drop gives up a connection that failed. By now another may be in its place,
// which is left alone.
func (d *dialed[T]) drop(c T) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.open && d.conn == c {
		d.open = false
		// Saying goodbye to a server that is gone can take long.
		go d.close(c)
	}
}

func (d *dialed[T]) end() {
	d.mu.Lock()
	c, open := d.conn, d.open
	d.mu.Unlock()
	if open {
		d.drop(c)
	}
}

// use runs work with a connection. When one that was open already turns out
// broken, the work is done again on a new one: every use of it can be repeated.
func use[T comparable, R any](ctx context.Context, d *dialed[T], work func(T) (R, error)) (R, error) {
	for {
		c, fresh, err := d.get(ctx)
		if err != nil {
			var none R
			return none, err
		}
		r, err := work(c)
		// Work that was called off says nothing about the connection, which others use.
		if !broken(err) || errors.Is(ctx.Err(), context.Canceled) {
			return r, err
		}
		d.drop(c)
		if fresh || ctx.Err() != nil {
			return r, err
		}
	}
}

// settled is how long a change that has begun is waited for once nobody asks for it any more.
const settled = 2 * time.Minute

// toTheEnd is a context for a change that must not be left half way. It fails if ctx has ended already.
func toTheEnd(ctx context.Context) (context.Context, context.CancelFunc, error) {
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	c, cancel := context.WithTimeout(context.WithoutCancel(ctx), settled)
	return c, cancel, nil
}

// tcp opens a connection that notices when the other end is gone.
func tcp(ctx context.Context, address string) (net.Conn, error) {
	d := net.Dialer{Timeout: dialTimeout, KeepAlive: 15 * time.Second}
	return d.DialContext(ctx, "tcp", address)
}

// linkless finds links in names on a server. The server follows them by itself,
// so every folder on the way has to be looked at; what was looked at is known
// for a minute. It is a server's word, which is what there is.
type linkless struct {
	mu    sync.Mutex
	known map[string]time.Time
}

// check looks at each part of name, and at the last one too unless it was only
// just made. A part that is not there yet is nobody's link.
func (l *linkless) check(name string, lstat func(name string) (fs.FileInfo, error)) error {
	if name == "." {
		return nil
	}
	parts := strings.Split(name, "/")
	at := "."
	for i, p := range parts {
		at = path.Join(at, p)
		last := i == len(parts)-1
		l.mu.Lock()
		seen, ok := l.known[at]
		l.mu.Unlock()
		if ok && !last && time.Since(seen) < time.Minute {
			continue
		}
		st, err := lstat(at)
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		if st.Mode()&(fs.ModeSymlink|fs.ModeIrregular) != 0 {
			return ErrLink
		}
		if last || !st.IsDir() {
			continue
		}
		l.mu.Lock()
		if l.known == nil || len(l.known) > 10_000 {
			l.known = map[string]time.Time{}
		}
		l.known[at] = time.Now()
		l.mu.Unlock()
	}
	return nil
}
