package channel

import (
	"context"
	"crypto/x509"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// PixelRoll's own server speaks HTTP/2 to whoever offers it, and a WebSocket
// cannot begin there: the client must not offer it.
func TestOverTLSWithAServerThatHasHTTP2(t *testing.T) {
	asked := make(chan string, 8)
	s := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked <- r.Proto
		if r.URL.Path != "/ws" {
			return
		}
		if c, err := websocket.Accept(w, r, nil); err == nil {
			c.CloseNow()
		}
	}))
	s.EnableHTTP2 = true
	s.StartTLS()
	defer s.Close()

	at, _ := url.Parse(s.URL)
	c := New(at, "t", slog.New(slog.NewTextHandler(io.Discard, nil)))
	ctx, done := context.WithTimeout(context.Background(), 10*time.Second)
	defer done()
	get := func() error {
		req, _ := http.NewRequestWithContext(ctx, "GET", s.URL, nil)
		res, err := c.HTTP.Do(req)
		if err == nil {
			res.Body.Close()
		}
		return err
	}
	// Its certificate is nobody's that this machine knows.
	if get() == nil {
		t.Fatal("a certificate that was not checked")
	}
	pool := x509.NewCertPool()
	pool.AddCert(s.Certificate())
	c.HTTP.Transport.(*http.Transport).TLSClientConfig.RootCAs = pool
	if err := get(); err != nil {
		t.Fatal(err)
	}
	ws, _, err := websocket.Dial(ctx, s.URL+"/ws", &websocket.DialOptions{HTTPClient: c.HTTP})
	if err != nil {
		t.Fatal(err)
	}
	ws.CloseNow()
	for range 2 {
		if p := <-asked; p != "HTTP/1.1" {
			t.Fatal(p)
		}
	}
}
