package main

import (
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

func init() {
	register("service", "start the agent with the computer: service install, or service remove", runService)
}

// The unit runs as the user, not as root, and may change nothing but the
// agent's own files and the user's folders.
const systemdUnit = `[Unit]
Description=PixelRoll agent
Wants=network-online.target
After=network-online.target

[Service]
ExecStart=%s run
Restart=on-failure
RestartSec=30
NoNewPrivileges=true
Nice=10

[Install]
WantedBy=default.target
`

const launchdPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>app.pixelroll.agent</string>
  <key>ProgramArguments</key><array><string>%s</string><string>run</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardErrorPath</key><string>%s</string>
</dict></plist>
`

// service is what makes one system start the agent.
type service struct {
	file, content string
	on, off       []string
}

func serviceFor(goos, exe, home string, d config.Dir) (service, error) {
	switch goos {
	case "linux":
		// systemd reads quotes, backslashes, % and $ in a command.
		quoted := `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`, "%", "%%", "$", "$$").Replace(exe) + `"`
		return service{
			file:    filepath.Join(home, ".config/systemd/user/pixelroll-agent.service"),
			content: fmt.Sprintf(systemdUnit, quoted),
			on:      []string{"systemctl --user daemon-reload", "systemctl --user enable --now pixelroll-agent", "loginctl enable-linger   # so that it runs when nobody is signed in"},
			off:     []string{"systemctl --user disable --now pixelroll-agent"},
		}, nil
	case "darwin":
		file := filepath.Join(home, "Library/LaunchAgents/app.pixelroll.agent.plist")
		return service{
			file:    file,
			content: fmt.Sprintf(launchdPlist, xmlText(exe), xmlText(d.State("agent.log"))),
			on:      []string{fmt.Sprintf("launchctl bootstrap gui/$(id -u) %q", file)},
			off:     []string{"launchctl bootout gui/$(id -u)/app.pixelroll.agent"},
		}, nil
	case "windows":
		return service{
			on:  []string{fmt.Sprintf(`schtasks /Create /TN "PixelRoll agent" /SC ONLOGON /RL LIMITED /TR "\"%s\" run"`, exe), `schtasks /Run /TN "PixelRoll agent"`},
			off: []string{`schtasks /End /TN "PixelRoll agent"`, `schtasks /Delete /TN "PixelRoll agent" /F`},
		}, nil
	}
	return service{}, fmt.Errorf("no start-up file for %s; have your system run \"pixelroll-agent run\"", goos)
}

func xmlText(s string) string {
	var b strings.Builder
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}

func runService(_ context.Context, d config.Dir, args []string) error {
	if len(args) != 1 || (args[0] != "install" && args[0] != "remove") {
		return errors.New("use: service install, or service remove")
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	s, err := serviceFor(runtime.GOOS, exe, home, d)
	if err != nil {
		return err
	}
	say := func(lines []string) {
		for _, l := range lines {
			fmt.Println("  " + l)
		}
	}
	if args[0] == "remove" {
		if s.file != "" {
			if err := os.Remove(s.file); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
			fmt.Println("Removed", s.file+".")
		}
		fmt.Println("To stop it, run:")
		say(s.off)
		return nil
	}
	if s.file != "" {
		if err := os.MkdirAll(filepath.Dir(s.file), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(s.file, []byte(s.content), 0o644); err != nil {
			return err
		}
		fmt.Println("Wrote", s.file+".")
	}
	fmt.Println("To start it now and with the computer, run:")
	say(s.on)
	return nil
}
