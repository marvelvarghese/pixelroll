package config

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestFilesAreForTheirOwnerOnly(t *testing.T) {
	d := Dir(filepath.Join(t.TempDir(), "agent"))
	id := &Identity{Server: "https://api.example.com", AgentID: "agt_1", Token: "secret-token"}
	if err := d.SaveIdentity(id); err != nil {
		t.Fatal(err)
	}
	got, err := d.Identity()
	if err != nil || *got != *id {
		t.Fatalf("%v %v", got, err)
	}
	if runtime.GOOS == "windows" {
		return
	}
	p := d.path("identity.json")
	st, _ := os.Stat(p)
	dir, _ := os.Stat(string(d))
	if st.Mode().Perm() != 0o600 || dir.Mode().Perm() != 0o700 {
		t.Fatalf("modes %v %v", st.Mode(), dir.Mode())
	}
	os.Chmod(p, 0o644)
	if _, err := d.Identity(); err == nil || strings.Contains(err.Error(), "secret-token") {
		t.Fatalf("a file others can read: %v", err)
	}
	os.WriteFile(p, []byte(`{"token": secret-token`), 0o600)
	os.Chmod(p, 0o600)
	if _, err := d.Identity(); err == nil || strings.Contains(err.Error(), "secret") {
		t.Fatalf("a broken file: %v", err)
	}
}

func TestServerIsHTTPS(t *testing.T) {
	for raw, ok := range map[string]bool{
		"https://photos.example.com": true, "https://photos.example.com/": true, "http://127.0.0.1:8787": true, "http://localhost:1": true,
		"http://photos.example.com": false, "ftp://x.test": false, "photos.example.com": false, "https://me:pw@x.test": false, "http://127.0.0.1.evil.test": false, "": false,
	} {
		if _, err := ServerURL(raw); (err == nil) != ok {
			t.Errorf("%q: %v", raw, err)
		}
	}
}

func TestCheck(t *testing.T) {
	abs, _ := filepath.Abs("x")
	good := Folder{Name: "nas", Kind: Local, Path: abs}
	for name, f := range map[string]Folder{
		"slash in the name": {Name: "a/b", Kind: Local, Path: abs}, "relative": {Name: "a", Kind: Local, Path: "x"},
		"share with a path": {Name: "a", Kind: SMB, Host: "h:445", Share: "a/b"}, "no host key": {Name: "a", Kind: SFTP, Host: "h:22", User: "u", Path: "/x"},
		"unknown": {Name: "a", Kind: "nfs"},
	} {
		if err := (&Config{Folders: []Folder{f}}).Check(); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if err := (&Config{Folders: []Folder{good, good}}).Check(); err == nil {
		t.Error("two of one name")
	}
	if err := (&Config{Folders: []Folder{good}, ML: &ML{URL: "http://192.168.1.2:3003"}}).Check(); err != nil {
		t.Error(err)
	}
}
