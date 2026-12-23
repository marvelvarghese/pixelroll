package update

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// release serves a release signed with a key made for this test alone.
func release(t *testing.T, v string, change func(m *Manifest, sig *[]byte)) (*Updater, string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the stand-in for the program is a shell script")
	}
	pub, priv, _ := ed25519.GenerateKey(nil)
	program := []byte("#!/bin/sh\necho " + v + "\n")
	sum := sha256.Sum256(program)
	mux := http.NewServeMux()
	srv := httptest.NewTLSServer(mux)
	t.Cleanup(srv.Close)
	m := &Manifest{Schema: 1, Version: v, Artifacts: map[string]Artifact{runtime.GOOS + "-" + runtime.GOARCH: {URL: srv.URL + "/program", SHA256: hex.EncodeToString(sum[:]), Size: int64(len(program))}}}
	var sig []byte
	body, _ := json.Marshal(m)
	sig = ed25519.Sign(priv, body)
	if change != nil {
		change(m, &sig)
		body2, _ := json.Marshal(m)
		if string(body2) != string(body) {
			body = body2
			sig = ed25519.Sign(priv, body)
		}
	}
	mux.HandleFunc("/latest.json", func(w http.ResponseWriter, _ *http.Request) { w.Write(body) })
	mux.HandleFunc("/latest.json.sig", func(w http.ResponseWriter, _ *http.Request) {
		w.Write([]byte(base64.StdEncoding.EncodeToString(sig) + "\n"))
	})
	mux.HandleFunc("/program", func(w http.ResponseWriter, _ *http.Request) { w.Write(program) })
	target := filepath.Join(t.TempDir(), "pixelroll-agent")
	if err := os.WriteFile(target, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	return &Updater{URL: srv.URL + "/latest.json", Key: base64.StdEncoding.EncodeToString(pub), Current: "1.2.3", Client: srv.Client(), Program: target}, target
}

func has(t *testing.T, file, want string) {
	t.Helper()
	b, _ := os.ReadFile(file)
	if string(b) != want {
		t.Fatalf("the program is %q", b)
	}
}

func TestInstallsANewerSignedRelease(t *testing.T) {
	u, target := release(t, "1.3.0", nil)
	m, err := u.Check(context.Background())
	if err != nil || m == nil {
		t.Fatalf("Check: %v %v", m, err)
	}
	if err := u.Install(context.Background(), m); err != nil {
		t.Fatal(err)
	}
	has(t, target, "#!/bin/sh\necho 1.3.0\n")
	has(t, target+".old", "old")
}

func TestNeverGoesBack(t *testing.T) {
	for _, v := range []string{"1.2.3", "1.2.2", "0.9.9", "1.3.0-beta", "01.3.0"} {
		u, target := release(t, v, nil)
		if m, err := u.Check(context.Background()); m != nil || err != nil {
			t.Fatalf("%s was offered: %v", v, err)
		}
		if err := u.Install(context.Background(), &Manifest{Version: v}); err == nil {
			t.Fatalf("%s was installed", v)
		}
		has(t, target, "old")
	}
}

func TestRefusesAnotherSignature(t *testing.T) {
	_, other, _ := ed25519.GenerateKey(nil)
	u, _ := release(t, "1.3.0", func(m *Manifest, sig *[]byte) {
		b, _ := json.Marshal(m)
		*sig = ed25519.Sign(other, b)
	})
	if m, err := u.Check(context.Background()); err == nil || m != nil {
		t.Fatal("a release signed with another key was accepted")
	}
	u.Key = ""
	if _, err := u.Check(context.Background()); err != ErrOff {
		t.Fatalf("without a key: %v", err)
	}
}

func TestRefusesAnotherFile(t *testing.T) {
	for name, change := range map[string]func(a *Artifact){
		"checksum": func(a *Artifact) { a.SHA256 = hex.EncodeToString(make([]byte, 32)) },
		"size":     func(a *Artifact) { a.Size-- },
		"http":     func(a *Artifact) { a.URL = "http" + a.URL[5:] },
	} {
		u, target := release(t, "1.3.0", func(m *Manifest, _ *[]byte) {
			k := runtime.GOOS + "-" + runtime.GOARCH
			a := m.Artifacts[k]
			change(&a)
			m.Artifacts[k] = a
		})
		m, err := u.Check(context.Background())
		if err != nil || m == nil {
			t.Fatal(name, err)
		}
		if err := u.Install(context.Background(), m); err == nil {
			t.Fatalf("%s: installed", name)
		}
		has(t, target, "old")
		left, _ := filepath.Glob(target + ".*")
		if len(left) != 0 {
			t.Fatalf("%s: left %v", name, left)
		}
	}
}

func TestDevelopmentBuildHasNoUpdates(t *testing.T) {
	if _, err := Builtin(); err != ErrOff {
		t.Fatalf("Builtin: %v", err)
	}
}
