package main

import (
	"context"
	"errors"
	"fmt"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/update"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/version"
)

func init() {
	register("update", "install a newer version now, or: update auto on|off", runUpdate)
}

func runUpdate(ctx context.Context, d config.Dir, args []string) error {
	if len(args) == 2 && args[0] == "auto" && (args[1] == "on" || args[1] == "off") {
		c, err := d.Load()
		if err != nil {
			return err
		}
		c.NoUpdates = args[1] == "off"
		if err := d.Save(c); err != nil {
			return err
		}
		if _, err := update.Builtin(); errors.Is(err, update.ErrOff) && args[1] == "on" {
			fmt.Println("Saved, but this build cannot update itself. Download new versions by hand.")
			return nil
		}
		fmt.Println("Automatic updates are", args[1]+".")
		return nil
	}
	if len(args) != 0 {
		return errors.New("use: update, update auto on, or update auto off")
	}
	u, err := update.Builtin()
	if errors.Is(err, update.ErrOff) {
		return errors.New("this build cannot update itself; download new versions by hand")
	}
	if err != nil {
		return err
	}
	m, err := u.Check(ctx)
	if err != nil {
		return err
	}
	if m == nil {
		fmt.Println("This is the newest version,", version.Version+".")
		return nil
	}
	if err := u.Install(ctx, m); err != nil {
		return err
	}
	fmt.Println("Installed", m.Version+". Restart the agent to use it.")
	return nil
}
