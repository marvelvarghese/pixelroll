package mlproxy

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/channel"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

func at(t *testing.T, h http.HandlerFunc) *Proxy {
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	p, err := New(config.ML{URL: srv.URL + "/"})
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestPassesAQuestionOn(t *testing.T) {
	p := at(t, func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		if r.Method != "POST" || r.URL.Path != "/predict" || r.Header.Get("Content-Type") != "multipart/form-data; boundary=x" || string(b) != "photo" {
			w.WriteHeader(400)
		}
		io.WriteString(w, `{"faces":[]}`)
	})
	a, err := p.Predict(context.Background(), "multipart/form-data; boundary=x", []byte("photo"))
	if err != nil || string(a.Data) != `{"faces":[]}` || a.Value != (Answered{200}) {
		t.Fatal(a, err)
	}
}

func TestAsksNobodyElse(t *testing.T) {
	asked := false
	other := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { asked = true }))
	defer other.Close()
	p := at(t, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL, http.StatusTemporaryRedirect)
	})
	a, err := p.Predict(context.Background(), "x", nil)
	if err != nil || asked || a.Value != (Answered{307}) || len(a.Data) != 0 {
		t.Fatal(a, err, asked)
	}
}

func TestSaysLittleOfAFailure(t *testing.T) {
	p := at(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(500)
		io.WriteString(w, "/home/somebody/models is missing")
	})
	if a, err := p.Predict(context.Background(), "x", nil); err != nil || len(a.Data) != 0 || a.Value != (Answered{500}) {
		t.Error(a, err)
	}
	p = at(t, func(w http.ResponseWriter, _ *http.Request) { w.Write(make([]byte, maxAnswer+1)) })
	var e *channel.Error
	if _, err := p.Predict(context.Background(), "x", nil); !errors.As(err, &e) || e.Code != channel.Invalid {
		t.Error(err)
	}
	p, _ = New(config.ML{URL: "http://127.0.0.1:1"})
	if _, err := p.Predict(context.Background(), "x", nil); !errors.As(err, &e) || e.Code != channel.Unavailable || strings.Contains(e.Msg, "127") {
		t.Error(err)
	}
	p = at(t, func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() })
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, err := p.Predict(ctx, "x", nil); err == nil {
		t.Error("for ever")
	}
}

func TestCheck(t *testing.T) {
	if err := at(t, func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, "pong") }).Check(context.Background()); err != nil {
		t.Error(err)
	}
	if err := at(t, func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, "<html>") }).Check(context.Background()); err == nil {
		t.Error("a web page")
	}
	for _, bad := range []string{"", "nas:3003", "file:///etc/passwd", "http://me:pw@nas:3003", "http://nas:3003/?x=1"} {
		if _, err := New(config.ML{URL: bad}); err == nil {
			t.Errorf("%q was accepted", bad)
		}
	}
}
