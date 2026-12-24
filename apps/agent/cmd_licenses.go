package main

import (
	"context"
	_ "embed"
	"fmt"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

// The licences of the code in this program, which ask to come along with it.
// Made by tooling/attribution/notices.mjs.
//
//go:embed third-party.txt
var licenses string

func init() {
	register("licenses", "show the licences of this program and of the code in it", func(context.Context, config.Dir, []string) error {
		_, err := fmt.Print(licenses)
		return err
	})
}
