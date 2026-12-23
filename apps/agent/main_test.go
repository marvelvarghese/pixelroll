package main

import (
	"encoding/xml"
	"flag"
	"io"
	"strings"
	"testing"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

func TestFlagsAfterWords(t *testing.T) {
	var ro bool
	var path string
	fs, err := flags("folder", []string{"add", "nas", "--path", "/x", "--read-only", "more"}, func(fs *flag.FlagSet) {
		fs.BoolVar(&ro, "read-only", false, "")
		fs.StringVar(&path, "path", "", "")
	})
	if err != nil || !ro || path != "/x" || strings.Join(fs.Args(), ",") != "add,nas,more" {
		t.Fatal(err, ro, path, fs.Args())
	}
}

func TestStartUpFilesKeepOddPaths(t *testing.T) {
	d := config.Dir("/c")
	s, _ := serviceFor("linux", `/opt/a "b" 50%/$x/agent`, "/home/me", d)
	if !strings.Contains(s.content, `ExecStart="/opt/a \"b\" 50%%/$$x/agent" run`) {
		t.Error(s.content)
	}
	s, _ = serviceFor("darwin", "/Apps/<me> & co/agent", "/Users/me", d)
	dec := xml.NewDecoder(strings.NewReader(s.content))
	for {
		if _, err := dec.Token(); err == io.EOF {
			break
		} else if err != nil {
			t.Fatal(err)
		}
	}
	if !strings.Contains(s.content, "/Apps/&lt;me&gt; &amp; co/agent") {
		t.Error(s.content)
	}
	if s, err := serviceFor("windows", `C:\a\agent.exe`, "", d); err != nil || !strings.Contains(s.on[0], `C:\a\agent.exe`) {
		t.Error(err, s.on)
	}
	if _, err := serviceFor("plan9", "", "", d); err == nil {
		t.Error("plan9")
	}
}
