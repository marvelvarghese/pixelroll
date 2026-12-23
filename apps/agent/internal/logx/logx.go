// Package logx writes the agent's log: a line for each thing that happened, on
// standard error. No token, code, password or file content is ever passed to it.
package logx

import (
	"log/slog"
	"os"
)

// New is the log of "run"; verbose adds a line for each piece of work.
func New(verbose bool) *slog.Logger {
	level := slog.LevelInfo
	if verbose {
		level = slog.LevelDebug
	}
	return slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: level}))
}
