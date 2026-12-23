package channel

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

const token = "pra_00000000000000000000000000_secret"

// fakeServer stands in for PixelRoll: talk is given each channel after its hello.
type fakeServer struct {
	*httptest.Server
	mu     sync.Mutex
	hellos []Hello
	sent   map[string][]byte
	head   map[string]http.Header
	bodies map[string]string
}

func serve(t *testing.T, talk func(ctx context.Context, n int, ws *websocket.Conn)) (*fakeServer, *Client, *bytes.Buffer) {
	t.Helper()
	f := &fakeServer{sent: map[string][]byte{}, head: map[string]http.Header{}, bodies: map[string]string{}}
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/agents/channel", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+token {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer ws.CloseNow()
		var h Hello
		_, b, err := ws.Read(r.Context())
		if err != nil || json.Unmarshal(b, &h) != nil {
			return
		}
		f.mu.Lock()
		f.hellos = append(f.hellos, h)
		n := len(f.hellos)
		f.mu.Unlock()
		ws.Write(r.Context(), websocket.MessageText, []byte(`{"type":"welcome"}`))
		talk(r.Context(), n, ws)
	})
	mux.HandleFunc("/v1/agents/streams/{id}", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if r.Method == http.MethodPut {
			f.sent[r.PathValue("id")], _ = io.ReadAll(r.Body)
			f.head[r.PathValue("id")] = r.Header
			w.WriteHeader(http.StatusNoContent)
			return
		}
		b, ok := f.bodies[r.PathValue("id")]
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("X-Agent-Body-Bytes", "5")
		io.WriteString(w, b)
	})
	f.Server = httptest.NewServer(mux)
	t.Cleanup(f.Close)
	u, _ := url.Parse(f.URL)
	log := &bytes.Buffer{}
	c := New(u, token, slog.New(slog.NewTextHandler(log, &slog.HandlerOptions{Level: slog.LevelDebug})))
	c.BackoffMin, c.BackoffMax = time.Millisecond, 5*time.Millisecond
	return f, c, log
}

func pongs(ctx context.Context, ws *websocket.Conn, other chan<- string) {
	for {
		_, b, err := ws.Read(ctx)
		if err != nil {
			close(other)
			return
		}
		if string(b) == "ping" {
			ws.Write(ctx, websocket.MessageText, []byte("pong"))
			continue
		}
		other <- string(b)
	}
}

func TestWork(t *testing.T) {
	answers := make(chan string, 20)
	f, c, log := serve(t, func(ctx context.Context, _ int, ws *websocket.Conn) {
		for _, m := range []string{
			`{"type":"work","id":"1","op":"echo","args":{"x":1},"timeoutMs":5000}`,
			`{"type":"work","id":"2","op":"bytes","args":{},"timeoutMs":5000}`,
			`{"type":"work","id":"3","op":"fetch","args":{},"timeoutMs":5000}`,
			`{"type":"work","id":"4","op":"rm -rf","args":{},"timeoutMs":5000}`,
			`{"type":"work","id":"5","op":"secret","args":{},"timeoutMs":5000}`,
			`{"type":"work","id":"6","op":"panic","args":{},"timeoutMs":5000}`,
			`{"type":"work","id":"7","op":"slow","args":{},"timeoutMs":1}`,
			`{"type":"work","id":"8","op":"slow","args":{},"timeoutMs":999999999999}`,
			`{"type":"cancel","id":"8"}`,
			`not json`, `{"type":"cancel","id":"nobody"}`,
		} {
			ws.Write(ctx, websocket.MessageText, []byte(m))
		}
		pongs(ctx, ws, answers)
	})
	f.bodies["3"] = "bytes"
	c.Hello = Hello{Folders: []Folder{{Name: "nas", Kind: "smb"}}, ML: true}
	c.Handle("echo", func(_ context.Context, w *Work) (any, error) {
		var a struct{ X int }
		return map[string]int{"y": 1}, w.Read(&a)
	})
	c.Handle("bytes", func(context.Context, *Work) (any, error) {
		return &Bytes{Data: []byte("abc"), Value: map[string]string{"name": "é"}}, nil
	})
	c.Handle("fetch", func(ctx context.Context, w *Work) (any, error) {
		r, n, err := w.Fetch(ctx)
		if err != nil {
			return nil, err
		}
		defer r.Close()
		b, err := io.ReadAll(r)
		return map[string]any{"n": n, "b": string(b)}, err
	})
	c.Handle("secret", func(context.Context, *Work) (any, error) {
		_, err := os.Open("/home/somebody/private/diary.txt")
		return nil, err
	})
	c.Handle("panic", func(context.Context, *Work) (any, error) { panic("at /home/somebody") })
	c.Handle("slow", func(ctx context.Context, _ *Work) (any, error) { <-ctx.Done(); return nil, ctx.Err() })
	ctx, stop := context.WithCancel(context.Background())
	done := make(chan error)
	go func() { done <- c.Run(ctx) }()

	got := map[string]result{}
	for len(got) < 7 {
		select {
		case s := <-answers:
			var r result
			json.Unmarshal([]byte(s), &r)
			got[r.ID] = r
		case <-time.After(5 * time.Second):
			t.Fatalf("answers so far: %v", got)
		}
	}
	stop()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if !got["1"].OK || !got["3"].OK || got["3"].Value.(map[string]any)["b"] != "bytes" {
		t.Error(got)
	}
	if _, answered := got["2"]; answered || string(f.sent["2"]) != "abc" || f.head["2"].Get("X-Agent-Sha256") != "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" || f.head["2"].Get("X-Agent-Value") != "%7B%22name%22:%22%C3%A9%22%7D" {
		t.Error("bytes", f.sent, f.head["2"])
	}
	if got["4"].Code != Refused {
		t.Error("an unknown op", got["4"])
	}
	for _, id := range []string{"5", "6", "7", "8"} {
		if got[id].OK || got[id].Code != Unavailable || strings.Contains(got[id].Message, "somebody") {
			t.Errorf("%s: %+v", id, got[id])
		}
	}
	if h := f.hellos[0]; h.Protocol != 1 || !h.ML || h.Folders[0].Name != "nas" {
		t.Error(h)
	}
	if strings.Contains(log.String(), "secret_") || strings.Contains(log.String(), token) {
		t.Error("the token is in the log")
	}
}

func TestComesBackAndStops(t *testing.T) {
	for code, want := range map[websocket.StatusCode]error{closeRevoked: ErrRevoked, closeReplaced: ErrReplaced, closeBadHello: ErrOutdated} {
		f, c, _ := serve(t, func(_ context.Context, n int, ws *websocket.Conn) {
			switch n {
			case 1:
				ws.CloseNow()
			case 2:
				ws.Close(websocket.StatusGoingAway, "deploy")
			default:
				ws.Close(code, "")
			}
		})
		if err := c.Run(context.Background()); !errors.Is(err, want) || len(f.hellos) != 3 {
			t.Errorf("%d: %v after %d", code, err, len(f.hellos))
		}
	}
}

func TestSilence(t *testing.T) {
	_, c, _ := serve(t, func(ctx context.Context, n int, ws *websocket.Conn) {
		if n == 2 {
			ws.Close(closeRevoked, "")
			return
		}
		// Reads, and never answers.
		for {
			if _, _, err := ws.Read(ctx); err != nil {
				return
			}
		}
	})
	c.PongWithin = 50 * time.Millisecond
	stopped := false
	c.Handle("x", func(ctx context.Context, _ *Work) (any, error) { <-ctx.Done(); stopped = true; return nil, nil })
	if err := c.Run(context.Background()); !errors.Is(err, ErrRevoked) || stopped {
		t.Fatal(err)
	}
}

func TestWorkEndsWithTheConnection(t *testing.T) {
	started, ended := make(chan struct{}), make(chan struct{})
	_, c, _ := serve(t, func(ctx context.Context, n int, ws *websocket.Conn) {
		if n == 2 {
			ws.Close(closeRevoked, "")
			return
		}
		ws.Write(ctx, websocket.MessageText, []byte(`{"type":"work","id":"1","op":"x","args":{},"timeoutMs":60000}`))
		<-started
		ws.CloseNow()
	})
	c.Handle("x", func(ctx context.Context, _ *Work) (any, error) {
		close(started)
		<-ctx.Done()
		close(ended)
		return nil, ctx.Err()
	})
	c.Run(context.Background())
	select {
	case <-ended:
	default:
		t.Fatal("the work went on")
	}
	if c.Busy() != 0 {
		t.Fatal("busy")
	}
}

func TestPair(t *testing.T) {
	status, body := 0, ""
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		io.WriteString(w, body)
	}))
	defer srv.Close()
	u, _ := config.ServerURL(srv.URL)
	c := New(u, "", slog.Default())
	for _, x := range []struct {
		status     int
		body, says string
	}{
		{201, `{"data":{"agentId":"agt_1","name":"NAS","token":"t"}}`, ""},
		{400, `{"error":{"code":"pairing_code_invalid"}}`, "does not work"},
		{429, `{}`, "wait a minute"},
		{200, `<html>`, "does not look like"},
		{302, ``, "does not look like"},
	} {
		status, body = x.status, x.body
		id, err := Pair(context.Background(), c.HTTP, u, "code")
		if x.says == "" {
			if err != nil || id.Token != "t" || id.Server != srv.URL {
				t.Error(id, err)
			}
		} else if err == nil || !strings.Contains(err.Error(), x.says) {
			t.Errorf("%d: %v", x.status, err)
		}
	}
}
