package main

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

func TestPlace(t *testing.T) {
	abs, _ := filepath.Abs("photos")
	for at, want := range map[string]config.Folder{
		"photos":                       {Kind: config.Local, Path: abs},
		"//nas/photos":                 {Kind: config.SMB, Host: "nas:445", Share: "photos"},
		"smb://nas:1445/photos/a b/c/": {Kind: config.SMB, Host: "nas:1445", Share: "photos", Path: "a b/c"},
		`\\nas\photos\a`:               {Kind: config.SMB, Host: "nas:445", Share: "photos", Path: "a"},
		"sftp://me@nas/srv/x":          {Kind: config.SFTP, Host: "nas:22", User: "me", Path: "/srv/x"},
		"sftp://me@[fe80::1]:23/x":     {Kind: config.SFTP, Host: "[fe80::1]:23", User: "me", Path: "/x"},
	} {
		if got, err := place("", at, ""); err != nil || !reflect.DeepEqual(got, want) {
			t.Errorf("%s: %+v %v", at, got, err)
		}
	}
	if _, err := place("", "//nas", ""); err == nil {
		t.Error("a host without a share")
	}
}

func TestAddingAFolder(t *testing.T) {
	d := config.Dir(filepath.Join(t.TempDir(), "agent"))
	run := func(args ...string) error { return runFolder(context.Background(), d, args) }
	empty, full := t.TempDir(), t.TempDir()
	os.WriteFile(filepath.Join(full, "holiday.jpg"), []byte("x"), 0o644)
	if err := run("add", "nas", empty); err != nil {
		t.Fatal(err)
	}
	if err := run("add", "nas", t.TempDir()); err == nil {
		t.Error("two of one name")
	}
	if err := run("add", "old", full); err == nil || !strings.Contains(err.Error(), "files in this folder already") {
		t.Error("a folder with files:", err)
	}
	if left, _ := os.ReadDir(full); len(left) != 1 {
		t.Error("a refused folder was changed", left)
	}
	if err := run("add", "old", full, "--read-only"); err != nil {
		t.Error(err)
	}
	if err := run("add", "gone", filepath.Join(empty, "nowhere")); err == nil {
		t.Error("a folder that is not there")
	}
	inside := filepath.Join(empty, "sub")
	os.Mkdir(inside, 0o755)
	for _, again := range []string{inside, empty} {
		if err := run("add", "again", again, "--with-files"); err == nil || !strings.Contains(err.Error(), "one copy, not two") {
			t.Error("one folder twice:", again, err)
		}
	}
	if err := run("check"); err != nil {
		t.Error(err)
	}
	if err := run("remove", "nas"); err != nil {
		t.Error(err)
	}
	c, _ := d.Load()
	if len(c.Folders) != 1 || c.Folders[0].Name != "old" || !c.Folders[0].ReadOnly {
		t.Error(c.Folders)
	}
	if run("add") == nil || run("what") == nil {
		t.Error("nonsense")
	}
}
