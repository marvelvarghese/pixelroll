package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/channel"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/transcode"
)

func init() {
	register("transcode", "pictures and playable copies of large videos: transcode on, off or check", runTranscode)
	parts = append(parts, func(ctx context.Context, d config.Dir, c *config.Config, ch *channel.Client) (func(), error) {
		if !c.Transcode.Enabled {
			return nil, nil
		}
		t, err := transcode.Find(ctx, c.Transcode)
		if err != nil {
			// The rest of the agent is worth having without it.
			ch.Log.Error("no videos", "why", err)
			return nil, nil
		}
		ch.Hello.Transcode = true
		w := &transcode.Worker{Channel: ch, Tool: t, Dir: workDir(d, c), Every: 3 * time.Minute, Extend: 5 * time.Minute}
		ch.AlsoBusy = w.Busy
		var done sync.WaitGroup
		done.Go(func() { w.Run(ctx) })
		return done.Wait, nil
	})
}

// workDir is a folder of this agent's own: it is emptied, so nobody else's may have its name.
func workDir(d config.Dir, c *config.Config) string {
	base := c.Transcode.WorkDir
	if base == "" {
		base = os.TempDir()
	}
	abs, _ := filepath.Abs(string(d))
	h := sha256.Sum256([]byte(abs))
	return filepath.Join(base, "pixelroll-agent-videos-"+hex.EncodeToString(h[:4]))
}

func runTranscode(ctx context.Context, d config.Dir, args []string) error {
	var x config.Transcode
	fs, err := flags("transcode", args, func(fs *flag.FlagSet) {
		fs.StringVar(&x.FFmpeg, "ffmpeg", "", "where ffmpeg is, when it is not on PATH")
		fs.StringVar(&x.WorkDir, "work-dir", "", "a folder with room for the largest video, instead of the system's temporary one")
		fs.IntVar(&x.MaxMinutes, "max-minutes", 0, "stop a video after this long (240)")
		fs.IntVar(&x.MaxMemoryMB, "max-memory-mb", 0, "the most memory ffmpeg may use, on Linux (4096)")
	})
	if err != nil {
		return err
	}
	c, err := d.Load()
	if err != nil {
		return err
	}
	switch {
	case fs.NArg() == 1 && fs.Arg(0) == "on":
		if x.WorkDir != "" {
			if x.WorkDir, err = filepath.Abs(x.WorkDir); err != nil {
				return err
			}
			if st, err := os.Stat(x.WorkDir); err != nil || !st.IsDir() {
				return errors.New("--work-dir is not a folder")
			}
		}
		if _, err := transcode.Find(ctx, x); err != nil {
			return err
		}
		x.Enabled = true
		c.Transcode = x
		if err := d.Save(c); err != nil {
			return err
		}
		fmt.Println("On. This computer fetches videos over 100 MB, makes a picture and a smaller copy of each, and sends those back.")
		return nil
	case fs.NArg() == 1 && fs.Arg(0) == "off":
		c.Transcode.Enabled = false
		if err := d.Save(c); err != nil {
			return err
		}
		fmt.Println("Off. Large videos wait, or go to another of your computers.")
		return nil
	case fs.NArg() == 1 && fs.Arg(0) == "check":
		if _, err := transcode.Find(ctx, c.Transcode); err != nil {
			return err
		}
		fmt.Println("ffmpeg can do what is needed.")
		return nil
	}
	return errors.New("use: transcode on, transcode off, or transcode check")
}
