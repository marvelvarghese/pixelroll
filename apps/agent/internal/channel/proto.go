// Package channel is the agent's side of its one connection to PixelRoll.
//
// The agent opens a WebSocket and is told over it what is wanted. Bytes travel
// in HTTPS requests that the agent makes itself. The messages are described in
// packages/contracts/src/agents.ts.
package channel

import (
	"encoding/json"
	"errors"
	"time"
)

const (
	protocol = 1
	// PieceBytes is the most of a file that is sent at once.
	PieceBytes = 8 << 20

	closeReplaced = 4001
	closeBadHello = 4002
	closeRevoked  = 4003

	// More work than this at once means that something is wrong at the other end.
	maxWork = 16
	// The longest any one piece of work may take, whatever is asked.
	maxTimeout = 30 * time.Minute
)

// Folder is what PixelRoll is told of a folder: never where it is.
type Folder struct {
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	ReadOnly bool   `json:"readOnly"`
}

// Hello says what this machine offers.
type Hello struct {
	Type      string   `json:"type"`
	Protocol  int      `json:"protocol"`
	Version   string   `json:"version"`
	System    string   `json:"system"`
	Folders   []Folder `json:"folders"`
	ML        bool     `json:"ml"`
	Transcode bool     `json:"transcode"`
}

type message struct {
	Type      string          `json:"type"`
	ID        string          `json:"id"`
	Op        string          `json:"op"`
	Args      json.RawMessage `json:"args"`
	TimeoutMs int64           `json:"timeoutMs"`
}

type result struct {
	Type    string `json:"type"`
	ID      string `json:"id"`
	OK      bool   `json:"ok"`
	Value   any    `json:"value,omitempty"`
	Code    string `json:"code,omitempty"`
	Message string `json:"message,omitempty"`
}

// Error is a failure PixelRoll is told of: a code it knows, and words that
// name nothing on this machine.
type Error struct {
	Code string
	Msg  string
}

func (e *Error) Error() string { return e.Msg }

// Codes for Error.
const (
	NotFound    = "not_found"
	Invalid     = "invalid"
	Conflict    = "conflict"
	Quota       = "quota"
	Refused     = "refused"
	Busy        = "busy"
	Unavailable = "unavailable"
	Changed     = "changed"
)

// Fail makes an Error.
func Fail(code, msg string) error { return &Error{code, msg} }

// outward is what PixelRoll hears of any error. Only an Error's own words leave the machine.
func outward(err error) (code, msg string) {
	var e *Error
	if errors.As(err, &e) {
		return e.Code, e.Msg
	}
	return Unavailable, "it did not work on the agent's side; its log says why"
}
