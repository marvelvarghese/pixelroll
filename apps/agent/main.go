// pixelroll-agent is a small program for a computer at home. It lets PixelRoll
// use folders, a machine-learning server and ffmpeg there, over connections
// that it opens itself: it listens on nothing.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"runtime"
	"sort"
	"syscall"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/version"
)

// command is one word of the command line.
type command struct {
	help string
	run  func(ctx context.Context, d config.Dir, args []string) error
}

var commands = map[string]command{}

// register is called by each command's own file.
func register(name, help string, run func(context.Context, config.Dir, []string) error) {
	commands[name] = command{help, run}
}

func init() {
	register("version", "say which version this is", func(_ context.Context, _ config.Dir, args []string) error {
		if len(args) == 1 && args[0] == "--short" {
			fmt.Println(version.Version)
			return nil
		}
		fmt.Printf("pixelroll-agent %s (%s-%s, source %s)\n", version.Version, runtime.GOOS, runtime.GOARCH, version.Commit)
		return nil
	})
}

func usage(w io.Writer) {
	fmt.Fprintln(w, "pixelroll-agent lets PixelRoll use this computer's folders, machine-learning server and ffmpeg.\n\nUsage: pixelroll-agent <command>")
	names := make([]string, 0, len(commands))
	for n := range commands {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		fmt.Fprintf(w, "  %-10s %s\n", n, commands[n].help)
	}
	fmt.Fprintln(w, "\nIts files are in PIXELROLL_AGENT_DIR, or in your configuration folder.")
}

// flags parses a command's flags; flag's own message is enough when they are wrong.
func flags(name string, args []string, define func(*flag.FlagSet)) (*flag.FlagSet, error) {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	define(fs)
	// Flags may stand after the words, as people write them.
	var words []string
	for {
		if err := fs.Parse(args); err != nil {
			return nil, err
		}
		if fs.NArg() == 0 {
			break
		}
		words = append(words, fs.Arg(0))
		args = fs.Args()[1:]
	}
	return fs, fs.Parse(append([]string{"--"}, words...))
}

func main() {
	if len(os.Args) < 2 || os.Args[1] == "help" || os.Args[1] == "--help" || os.Args[1] == "-h" {
		usage(os.Stdout)
		return
	}
	c, ok := commands[os.Args[1]]
	if !ok {
		usage(os.Stderr)
		os.Exit(2)
	}
	dir, err := config.Default()
	if err == nil {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		err = c.run(ctx, dir, os.Args[2:])
		stop()
	}
	if errors.Is(err, flag.ErrHelp) {
		return
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "pixelroll-agent:", err)
		os.Exit(1)
	}
}
