package channel

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/rand/v2"
	"net"
	"net/http"
	"net/url"
	"runtime"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/version"
)

// How the agent ends for good. After anything else it connects again.
var (
	ErrRevoked  = errors.New("this agent was revoked in PixelRoll; pair it again to use it")
	ErrReplaced = errors.New("the same agent runs a second time, here or on another machine; this one stops")
	ErrOutdated = errors.New("PixelRoll does not understand this version of the agent any more; install a newer one")
)

// Work is one thing PixelRoll asked for.
type Work struct {
	ID   string
	Args json.RawMessage
	c    *Client
}

// Read decodes the arguments.
func (w *Work) Read(into any) error {
	if err := json.Unmarshal(w.Args, into); err != nil {
		return Fail(Invalid, "the arguments cannot be read")
	}
	return nil
}

// Bytes is an answer that is sent as bytes, with a small value beside it.
type Bytes struct {
	Data  []byte
	Value any
}

// Handler does one kind of work. Its answer is a value for JSON, or *Bytes.
type Handler func(ctx context.Context, w *Work) (any, error)

// Client holds the channel.
type Client struct {
	Server *url.URL
	Token  string
	Hello  Hello
	Log    *slog.Logger

	// Tests make these shorter.
	PingEvery, PongWithin time.Duration
	BackoffMin            time.Duration
	BackoffMax            time.Duration

	HTTP *http.Client
	// AlsoBusy says whether work goes on that did not come over the channel.
	AlsoBusy func() bool
	handlers map[string]Handler
	busy     atomic.Int32
	online   atomic.Bool
}

// New makes a client. Certificates are always checked, and a redirect is never
// followed, since it would carry the token elsewhere.
func New(server *url.URL, token string, log *slog.Logger) *Client {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.MaxIdleConnsPerHost = maxWork
	// PixelRoll answers once a file is where it belongs, which may be a slow disk.
	t.ResponseHeaderTimeout = 10 * time.Minute
	// The WebSocket's handshake needs HTTP/1.1; its requests go through this transport too.
	t.ForceAttemptHTTP2 = false
	t.Protocols = new(http.Protocols)
	t.Protocols.SetHTTP1(true)
	// A clone offers what the original did, HTTP/2 first, and a server that has it would answer in it.
	t.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12, NextProtos: []string{"http/1.1"}}
	return &Client{
		Server: server, Token: token, Log: log,
		PingEvery: 25 * time.Second, PongWithin: 20 * time.Second, BackoffMin: time.Second, BackoffMax: 5 * time.Minute,
		HTTP:     &http.Client{Transport: t, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		handlers: map[string]Handler{},
	}
}

// Handle says who does the work called op.
func (c *Client) Handle(op string, h Handler) { c.handlers[op] = h }

// Busy is how many pieces of work are being done now.
func (c *Client) Busy() int {
	n := int(c.busy.Load())
	if c.AlsoBusy != nil && c.AlsoBusy() {
		n++
	}
	return n
}

// Online says whether the channel is open.
func (c *Client) Online() bool { return c.online.Load() }

// Request is an HTTPS request to PixelRoll with the agent's token.
func (c *Client) Request(ctx context.Context, method, path string, body io.Reader) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.Server.String()+path, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("User-Agent", "pixelroll-agent/"+version.Version)
	return req, nil
}

// Run keeps the channel open until ctx ends or the agent is not wanted any more.
func (c *Client) Run(ctx context.Context) error {
	wait := c.BackoffMin
	for {
		began := time.Now()
		err := c.once(ctx)
		c.online.Store(false)
		if ctx.Err() != nil {
			return nil
		}
		if errors.Is(err, ErrRevoked) || errors.Is(err, ErrReplaced) || errors.Is(err, ErrOutdated) {
			return err
		}
		if time.Since(began) > time.Minute {
			wait = c.BackoffMin
		}
		// Anywhere up to the full wait, so that after an outage not all agents come at once.
		pause := c.BackoffMin/2 + rand.N(wait)
		c.Log.Info("not connected; trying again", "in", pause.Round(100*time.Millisecond), "why", err)
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(pause):
		}
		wait = min(wait*2, c.BackoffMax)
	}
}

func (c *Client) once(ctx context.Context) error {
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	dialCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	header := http.Header{"Authorization": {"Bearer " + c.Token}, "User-Agent": {"pixelroll-agent/" + version.Version}}
	ws, res, err := websocket.Dial(dialCtx, c.Server.String()+"/v1/agents/channel", &websocket.DialOptions{HTTPClient: c.HTTP, HTTPHeader: header})
	if err != nil {
		if res != nil && res.StatusCode == http.StatusUnauthorized {
			return errors.New("PixelRoll does not know this agent; if this goes on, it was revoked and has to be paired again")
		}
		if res != nil && res.StatusCode != http.StatusSwitchingProtocols {
			return fmt.Errorf("PixelRoll answered %d", res.StatusCode)
		}
		return plain(err)
	}
	defer ws.CloseNow()
	ws.SetReadLimit(1 << 20)

	hello := c.Hello
	hello.Type, hello.Protocol, hello.Version, hello.System = "hello", protocol, version.Version, runtime.GOOS+"-"+runtime.GOARCH
	if hello.Folders == nil {
		hello.Folders = []Folder{}
	}
	if err := send(ctx, ws, hello); err != nil {
		return plain(err)
	}

	// All work belongs to this connection: when it ends, so does the work.
	var works sync.WaitGroup
	defer works.Wait()
	defer stop()
	running := map[string]context.CancelFunc{}
	var mu sync.Mutex
	pongs := make(chan struct{}, 1)
	go c.beat(ctx, stop, ws, pongs)

	for {
		kind, data, err := ws.Read(ctx)
		if err != nil {
			switch websocket.CloseStatus(err) {
			case closeRevoked:
				return ErrRevoked
			case closeReplaced:
				return ErrReplaced
			case closeBadHello:
				return ErrOutdated
			}
			if ctx.Err() != nil {
				return errors.New("the connection went silent")
			}
			return plain(err)
		}
		if kind != websocket.MessageText {
			continue
		}
		if string(data) == "pong" {
			select {
			case pongs <- struct{}{}:
			default:
			}
			continue
		}
		var m message
		if json.Unmarshal(data, &m) != nil {
			continue
		}
		switch m.Type {
		case "welcome":
			c.online.Store(true)
			c.Log.Info("connected", "server", c.Server.Host)
		case "cancel":
			mu.Lock()
			if cancel := running[m.ID]; cancel != nil {
				cancel()
			}
			mu.Unlock()
		case "work":
			if c.busy.Load() >= maxWork {
				_ = send(ctx, ws, result{Type: "result", ID: m.ID, Code: Busy, Message: "the agent has enough to do"})
				continue
			}
			limit := time.Duration(min(max(m.TimeoutMs, 1000), maxTimeout.Milliseconds())) * time.Millisecond
			workCtx, cancel := context.WithTimeout(ctx, limit)
			mu.Lock()
			running[m.ID] = cancel
			mu.Unlock()
			c.busy.Add(1)
			works.Add(1)
			go func() {
				defer works.Done()
				defer c.busy.Add(-1)
				defer func() {
					mu.Lock()
					delete(running, m.ID)
					mu.Unlock()
					cancel()
				}()
				r := c.do(workCtx, m)
				if r != nil && ctx.Err() == nil {
					_ = send(ctx, ws, *r)
				}
			}()
		}
	}
}

// beat says "ping" and ends the connection when nothing comes back: a machine
// that slept or changed network finds out here.
func (c *Client) beat(ctx context.Context, stop context.CancelFunc, ws *websocket.Conn, pongs <-chan struct{}) {
	tick := time.NewTicker(c.PingEvery)
	defer tick.Stop()
	for {
		w, cancel := context.WithTimeout(ctx, c.PongWithin)
		err := ws.Write(w, websocket.MessageText, []byte("ping"))
		if err == nil {
			select {
			case <-pongs:
			case <-w.Done():
				err = w.Err()
			}
		}
		cancel()
		if err != nil {
			stop()
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// do runs one piece of work. It returns nil when the answer went as bytes.
func (c *Client) do(ctx context.Context, m message) (r *result) {
	began := time.Now()
	fail := func(err error) *result {
		code, msg := outward(err)
		c.Log.Debug("work failed", "op", m.Op, "code", code, "why", err)
		if code == Unavailable {
			c.Log.Warn("work failed", "op", m.Op, "why", err)
		}
		return &result{Type: "result", ID: m.ID, Code: code, Message: msg}
	}
	// A bug in one kind of work must not end the others.
	defer func() {
		if p := recover(); p != nil {
			r = fail(fmt.Errorf("panic: %v", p))
		}
	}()
	h := c.handlers[m.Op]
	if h == nil {
		return fail(Fail(Refused, "this agent does not do that"))
	}
	v, err := h(ctx, &Work{ID: m.ID, Args: m.Args, c: c})
	if err != nil {
		return fail(err)
	}
	if b, ok := v.(*Bytes); ok {
		if err := c.sendBytes(ctx, m.ID, b); err != nil {
			return fail(err)
		}
		c.Log.Debug("work done", "op", m.Op, "bytes", len(b.Data), "took", time.Since(began).Round(time.Millisecond))
		return nil
	}
	c.Log.Debug("work done", "op", m.Op, "took", time.Since(began).Round(time.Millisecond))
	return &result{Type: "result", ID: m.ID, OK: true, Value: v}
}

func (c *Client) sendBytes(ctx context.Context, id string, b *Bytes) error {
	req, err := c.Request(ctx, http.MethodPut, "/v1/agents/streams/"+url.PathEscape(id), bytes.NewReader(b.Data))
	if err != nil {
		return err
	}
	// An empty body would otherwise be no body.
	if len(b.Data) == 0 {
		req.Body, req.ContentLength = io.NopCloser(bytes.NewReader(nil)), -1
	}
	sum := sha256.Sum256(b.Data)
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("X-Agent-Sha256", hex.EncodeToString(sum[:]))
	if b.Value != nil {
		v, err := json.Marshal(b.Value)
		if err != nil {
			return err
		}
		req.Header.Set("X-Agent-Value", url.PathEscape(string(v)))
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return plain(err)
	}
	defer drain(res.Body)
	if res.StatusCode/100 != 2 {
		return fmt.Errorf("PixelRoll answered %d to the bytes", res.StatusCode)
	}
	return nil
}

// Body is the bytes that go with a piece of work.
type Body struct {
	io.ReadCloser
	ContentType string
}

// Fetch opens the bytes that go with the work, and says how many there are.
func (w *Work) Fetch(ctx context.Context) (*Body, int64, error) {
	req, err := w.c.Request(ctx, http.MethodGet, "/v1/agents/streams/"+url.PathEscape(w.ID), nil)
	if err != nil {
		return nil, 0, err
	}
	res, err := w.c.HTTP.Do(req)
	if err != nil {
		return nil, 0, plain(err)
	}
	if res.StatusCode != http.StatusOK {
		drain(res.Body)
		return nil, 0, fmt.Errorf("PixelRoll answered %d for the bytes", res.StatusCode)
	}
	n, err := strconv.ParseInt(res.Header.Get("X-Agent-Body-Bytes"), 10, 64)
	if err != nil || n < 0 {
		res.Body.Close()
		return nil, 0, errors.New("PixelRoll did not say how many bytes there are")
	}
	return &Body{res.Body, res.Header.Get("Content-Type")}, n, nil
}

func drain(b io.ReadCloser) {
	_, _ = io.CopyN(io.Discard, b, 64<<10)
	b.Close()
}

func send(ctx context.Context, ws *websocket.Conn, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	w, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	return ws.Write(w, websocket.MessageText, b)
}

// plain takes the address out of a network error: logs get pasted into public
// places, and what is left says enough.
func plain(err error) error {
	var u *url.Error
	if errors.As(err, &u) {
		err = u.Err
	}
	var n *net.OpError
	if errors.As(err, &n) {
		return fmt.Errorf("%s: %w", n.Op, n.Err)
	}
	return err
}
