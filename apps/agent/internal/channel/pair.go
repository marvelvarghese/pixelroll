package channel

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"runtime"
	"time"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/version"
)

// Pair trades a one-time code for this machine's own token.
func Pair(ctx context.Context, h *http.Client, server *url.URL, code string) (*config.Identity, error) {
	body, err := json.Marshal(map[string]string{"code": code, "version": version.Version, "system": runtime.GOOS + "-" + runtime.GOARCH})
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, server.String()+"/v1/agents:pair", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := h.Do(req)
	if err != nil {
		return nil, plain(err)
	}
	defer res.Body.Close()
	var answer struct {
		Data struct {
			AgentID string `json:"agentId"`
			Name    string `json:"name"`
			Token   string `json:"token"`
		} `json:"data"`
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	err = json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&answer)
	switch {
	case res.StatusCode == http.StatusTooManyRequests:
		return nil, errors.New("too many tries; wait a minute")
	case err == nil && answer.Error.Code == "pairing_code_invalid":
		return nil, errors.New("this code does not work: it is wrong, used, or older than ten minutes. Get a new one in PixelRoll, under Settings, Storage, Agents")
	case err == nil && answer.Error.Code == "agent_limit_reached":
		return nil, errors.New("the workspace has as many agents as it may; revoke one first")
	case err != nil || res.StatusCode != http.StatusCreated || answer.Data.Token == "" || answer.Data.AgentID == "":
		return nil, fmt.Errorf("this does not look like PixelRoll's API: it answered %d", res.StatusCode)
	}
	return &config.Identity{Server: server.String(), AgentID: answer.Data.AgentID, Name: answer.Data.Name, Token: answer.Data.Token}, nil
}

// Leave gives the token back.
func (c *Client) Leave(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := c.Request(ctx, http.MethodDelete, "/v1/agents/self", nil)
	if err != nil {
		return err
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return plain(err)
	}
	defer drain(res.Body)
	// 401: it was revoked already.
	if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusUnauthorized {
		return fmt.Errorf("PixelRoll answered %d", res.StatusCode)
	}
	return nil
}
