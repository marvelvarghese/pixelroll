package main

import (
	"context"
	"errors"
	"fmt"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/channel"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/mlproxy"
)

func init() {
	register("ml", "the Immich machine-learning server PixelRoll may ask: ml set URL, ml check, ml off", runML)
	parts = append(parts, func(_ context.Context, _ config.Dir, c *config.Config, ch *channel.Client) (func(), error) {
		if c.ML == nil {
			return nil, nil
		}
		p, err := mlproxy.New(*c.ML)
		if err != nil {
			return nil, err
		}
		ch.Hello.ML = true
		p.Register(ch)
		return nil, nil
	})
}

func runML(ctx context.Context, d config.Dir, args []string) error {
	c, err := d.Load()
	if err != nil {
		return err
	}
	switch {
	case len(args) == 2 && args[0] == "set":
		ml := config.ML{URL: args[1]}
		p, err := mlproxy.New(ml)
		if err != nil {
			return err
		}
		c.ML = &ml
		if err := d.Save(c); err != nil {
			return err
		}
		if err := p.Check(ctx); err != nil {
			fmt.Printf("Saved, but it does not work yet: %v\n", err)
			return nil
		}
		fmt.Println("Saved, and it answers. Add it in PixelRoll under AI, \"Immich machine learning at home\".")
		return nil
	case len(args) == 1 && args[0] == "off":
		c.ML = nil
		if err := d.Save(c); err != nil {
			return err
		}
		fmt.Println("PixelRoll cannot ask a machine-learning server through this computer any more.")
		return nil
	case len(args) == 1 && args[0] == "check":
		if c.ML == nil {
			return errors.New("no server is set: use \"pixelroll-agent ml set http://…:3003\"")
		}
		p, err := mlproxy.New(*c.ML)
		if err != nil {
			return err
		}
		if err := p.Check(ctx); err != nil {
			return err
		}
		fmt.Println("It answers.")
		return nil
	}
	return errors.New("use: ml set http://192.168.1.20:3003, ml check, or ml off")
}
