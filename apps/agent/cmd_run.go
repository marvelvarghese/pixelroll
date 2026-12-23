package main

import (
	"context"
	"errors"
	"flag"
	"log/slog"
	"math/rand/v2"
	"os"
	"time"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/channel"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/logx"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/update"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/version"
)

func init() {
	register("run", "work for PixelRoll until stopped", runRun)
}

// parts are what the agent can do. Each adds itself to the channel according
// to the configuration, and returns what to tidy up afterwards.
var parts []func(ctx context.Context, d config.Dir, c *config.Config, ch *channel.Client) (func(), error)

func runRun(ctx context.Context, d config.Dir, args []string) error {
	var verbose bool
	if _, err := flags("run", args, func(fs *flag.FlagSet) {
		fs.BoolVar(&verbose, "verbose", false, "log each piece of work")
	}); err != nil {
		return err
	}
	log := logx.New(verbose)
	log.Info("pixelroll-agent", "version", version.Version)
	for {
		again, err := session(ctx, d, log)
		if errors.Is(err, channel.ErrRevoked) || errors.Is(err, channel.ErrReplaced) || errors.Is(err, channel.ErrOutdated) {
			// Not a failure: a service that started it again would change nothing,
			// or have two copies push each other out for ever.
			log.Error(err.Error())
			return nil
		}
		if err != nil || !again || ctx.Err() != nil {
			return err
		}
	}
}

// session works with one reading of the configuration. It asks to be run again
// when that changed.
func session(ctx context.Context, d config.Dir, log *slog.Logger) (again bool, err error) {
	id, err := d.Identity()
	if err != nil {
		return false, err
	}
	stamp := changedAt(d)
	conf, err := d.Load()
	if err != nil {
		return false, err
	}
	server, err := config.ServerURL(id.Server)
	if err != nil {
		return false, err
	}
	ch := channel.New(server, id.Token, log)
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	for _, p := range parts {
		tidy, err := p(ctx, d, conf, ch)
		if err != nil {
			return false, err
		}
		if tidy != nil {
			defer tidy()
		}
	}
	if !conf.NoUpdates {
		go updates(ctx, ch, log)
	}
	changed := false
	watched := make(chan struct{})
	go func() {
		defer close(watched)
		for {
			select {
			case <-ctx.Done():
				return
			case <-time.After(5 * time.Second):
			}
			if changedAt(d).Equal(stamp) {
				continue
			}
			if _, err := d.Load(); err != nil {
				log.Error("the configuration changed, but cannot be used; going on with the old one", "why", err)
				stamp = changedAt(d)
				continue
			}
			log.Info("the configuration changed")
			changed = true
			stop()
			return
		}
	}()
	err = ch.Run(ctx)
	stop()
	<-watched
	return changed && err == nil, err
}

func changedAt(d config.Dir) time.Time {
	st, err := os.Stat(d.ConfigPath())
	if err != nil {
		return time.Time{}
	}
	return st.ModTime()
}

// updates looks for a new version once a day, and changes over when nothing is being done.
func updates(ctx context.Context, ch *channel.Client, log *slog.Logger) {
	u, err := update.Builtin()
	if err != nil {
		if !errors.Is(err, update.ErrOff) {
			log.Warn("no automatic updates", "why", err)
		}
		return
	}
	wait := time.Hour + rand.N(time.Hour)
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		wait = 20*time.Hour + rand.N(8*time.Hour)
		m, err := u.Check(ctx)
		if err == nil && m != nil {
			err = u.Install(ctx, m)
		}
		if err != nil {
			log.Warn("no update", "why", err)
			continue
		}
		if m == nil {
			continue
		}
		log.Info("updated; starting anew", "version", m.Version)
		for ch.Busy() > 0 && ctx.Err() == nil {
			time.Sleep(time.Second)
		}
		if ctx.Err() == nil {
			log.Error("could not start anew; the new version is used at the next start", "why", update.Restart(u.Program))
		}
		return
	}
}
