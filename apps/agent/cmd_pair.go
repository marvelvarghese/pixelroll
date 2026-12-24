package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"strings"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/channel"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/logx"
)

func init() {
	register("pair", "connect this computer to PixelRoll: pair --server https://… [code]", runPair)
	register("unpair", "take this computer off PixelRoll again", runUnpair)
}

func runPair(ctx context.Context, d config.Dir, args []string) error {
	var server string
	fs, err := flags("pair", args, func(fs *flag.FlagSet) {
		fs.StringVar(&server, "server", "", "the address of PixelRoll's API, which the Agents page shows")
	})
	if err != nil {
		return err
	}
	u, err := config.ServerURL(server)
	if err != nil {
		return fmt.Errorf("--server: %w", err)
	}
	if _, err := d.Identity(); err == nil {
		return errors.New("this computer is paired already; run \"pixelroll-agent unpair\" first")
	} else if !errors.Is(err, config.ErrNotPaired) {
		return err
	}
	code := strings.Join(fs.Args(), "")
	if code == "" {
		fmt.Print("Code from PixelRoll (Settings, Storage, Agents): ")
		if code, err = bufio.NewReader(os.Stdin).ReadString('\n'); err != nil && code == "" {
			return errors.New("no code")
		}
	}
	id, err := channel.Pair(ctx, channel.New(u, "", logx.New(false)).HTTP, u, strings.TrimSpace(code))
	if err != nil {
		return err
	}
	if err := d.SaveIdentity(id); err != nil {
		return err
	}
	fmt.Printf("Paired as %q. Next: say what PixelRoll may use here, then start the agent with \"pixelroll-agent run\".\n", id.Name)
	return nil
}

func runUnpair(ctx context.Context, d config.Dir, args []string) error {
	if len(args) != 0 {
		return errors.New("unpair takes no arguments")
	}
	id, err := d.Identity()
	if err != nil {
		return err
	}
	u, err := config.ServerURL(id.Server)
	if err != nil {
		return err
	}
	said := channel.New(u, id.Token, logx.New(false)).Leave(ctx)
	if err := d.Forget(); err != nil {
		return err
	}
	if said != nil {
		fmt.Printf("The token is deleted here, but PixelRoll could not be told (%v). Revoke %q there too, under Settings, Storage, Agents.\n", said, id.Name)
		return nil
	}
	fmt.Println("This computer is not connected to PixelRoll any more. Your folders and files are as they were.")
	return nil
}
