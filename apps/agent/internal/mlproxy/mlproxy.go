// Package mlproxy passes PixelRoll's questions about photos to the one
// machine-learning server the user set up, and its answers back.
//
// The address is the user's and cannot be changed or added to from outside:
// PixelRoll sends a question, and never says where it should go.
package mlproxy

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/channel"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

const (
	// A preview is well under this.
	maxQuestion = 20 << 20
	maxAnswer   = channel.PieceBytes
)

// Proxy asks one server.
type Proxy struct {
	predict, ping string
	client        *http.Client
}

// New makes the proxy for the user's setting.
func New(c config.ML) (*Proxy, error) {
	u, err := config.MLURL(c.URL)
	if err != nil {
		return nil, err
	}
	at := u.String()
	return &Proxy{predict: at + "/predict", ping: at + "/ping", client: &http.Client{
		// A redirect could lead anywhere in the house.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		// The server is at home, so the way there is not through a proxy.
		Transport: &http.Transport{DialContext: (&net.Dialer{Timeout: 10 * time.Second}).DialContext, TLSHandshakeTimeout: 10 * time.Second, MaxIdleConnsPerHost: 2, IdleConnTimeout: time.Minute},
	}}, nil
}

// Check says whether a machine-learning server answers there.
func (p *Proxy) Check(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.ping, nil)
	if err != nil {
		return err
	}
	res, err := p.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 100))
	if res.StatusCode != http.StatusOK || strings.Trim(strings.TrimSpace(string(b)), `"`) != "pong" {
		return errors.New("something answers there, but it is not Immich's machine-learning server")
	}
	return nil
}

// Answered is the server's status, beside its answer.
type Answered struct {
	Status int `json:"status"`
}

// Predict passes a question on.
func (p *Proxy) Predict(ctx context.Context, contentType string, question []byte) (*channel.Bytes, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.predict, bytes.NewReader(question))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", contentType)
	res, err := p.client.Do(req)
	if err != nil {
		if ctx.Err() == nil {
			return nil, channel.Fail(channel.Unavailable, "the machine-learning server at home does not answer")
		}
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		// What it says may name things at home.
		return &channel.Bytes{Value: Answered{res.StatusCode}}, nil
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, maxAnswer+1))
	if err != nil {
		return nil, err
	}
	if len(b) > maxAnswer {
		return nil, channel.Fail(channel.Invalid, "the machine-learning server's answer is too large")
	}
	return &channel.Bytes{Data: b, Value: Answered{res.StatusCode}}, nil
}

// Register lets PixelRoll ask.
func (p *Proxy) Register(c *channel.Client) {
	c.Handle("ml.predict", func(ctx context.Context, w *channel.Work) (any, error) {
		body, n, err := w.Fetch(ctx)
		if err != nil {
			return nil, err
		}
		defer body.Close()
		if n > maxQuestion || !strings.HasPrefix(body.ContentType, "multipart/form-data;") {
			return nil, channel.Fail(channel.Invalid, "that is not a question about a photo")
		}
		b := make([]byte, n)
		if _, err := io.ReadFull(body, b); err != nil {
			return nil, channel.Fail(channel.Unavailable, "the photo did not arrive whole")
		}
		return p.Predict(ctx, body.ContentType, b)
	})
}
