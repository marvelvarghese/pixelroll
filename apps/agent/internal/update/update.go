// Package update replaces this program with a newer release of itself.
//
// It installs only what is signed with the key built into this binary, only a
// later version than this one, and only the file whose checksum the signed
// list names. A build without a key never updates.
package update

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/version"
)

// ErrOff means that this build has no key to check updates with.
var ErrOff = errors.New("this build does not update itself")

const (
	maxManifest = 64 << 10
	maxBinary   = 200 << 20
)

// Artifact is the program for one system.
type Artifact struct {
	URL    string `json:"url"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

// Manifest is latest.json. Its signature, in base64, is beside it as latest.json.sig.
type Manifest struct {
	Schema    int                 `json:"schema"`
	Version   string              `json:"version"`
	Artifacts map[string]Artifact `json:"artifacts"`
}

// Updater looks for releases at URL that Key signed.
type Updater struct {
	URL     string
	Key     string
	Current string
	Client  *http.Client
	// Program is the file that is replaced.
	Program string
}

// Builtin is the updater this binary was built with.
func Builtin() (*Updater, error) {
	if version.UpdateKey == "" || version.UpdateURL == "" {
		return nil, ErrOff
	}
	exe, err := os.Executable()
	if err == nil {
		exe, err = filepath.EvalSymlinks(exe)
	}
	if err != nil {
		return nil, err
	}
	return &Updater{URL: version.UpdateURL, Key: version.UpdateKey, Current: version.Version, Client: Client(), Program: exe}, nil
}

// Client follows redirects to https only.
func Client() *http.Client {
	return &http.Client{
		Timeout: 30 * time.Minute,
		CheckRedirect: func(r *http.Request, via []*http.Request) error {
			if r.URL.Scheme != "https" || len(via) > 5 {
				return errors.New("refused a redirect")
			}
			return nil
		},
	}
}

func (u *Updater) get(ctx context.Context, url string, limit int64) ([]byte, error) {
	res, err := u.open(ctx, url)
	if err != nil {
		return nil, err
	}
	defer res.Close()
	b, err := io.ReadAll(io.LimitReader(res, limit+1))
	if err == nil && int64(len(b)) > limit {
		err = errors.New("the answer is too large")
	}
	return b, err
}

func (u *Updater) open(ctx context.Context, url string) (io.ReadCloser, error) {
	if !strings.HasPrefix(url, "https://") {
		return nil, errors.New("updates come over https only")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	res, err := u.Client.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		return nil, fmt.Errorf("the update server answered %d", res.StatusCode)
	}
	return res.Body, nil
}

// Check returns the newer release, or nil when this one is the newest.
func (u *Updater) Check(ctx context.Context) (*Manifest, error) {
	key, err := base64.StdEncoding.DecodeString(u.Key)
	if err != nil || len(key) != ed25519.PublicKeySize {
		return nil, ErrOff
	}
	body, err := u.get(ctx, u.URL, maxManifest)
	if err != nil {
		return nil, err
	}
	text, err := u.get(ctx, u.URL+".sig", 1024)
	if err != nil {
		return nil, err
	}
	sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(text)))
	if err != nil || !ed25519.Verify(key, body, sig) {
		return nil, errors.New("the release is not signed with PixelRoll's key; nothing was installed")
	}
	m := &Manifest{}
	if err := json.Unmarshal(body, m); err != nil || m.Schema != 1 {
		return nil, errors.New("the list of releases cannot be read by this version")
	}
	if !version.Newer(m.Version, u.Current) {
		return nil, nil
	}
	return m, nil
}

// Install puts the release in this program's place. The old one stays beside
// it as <name>.old until the next update.
func (u *Updater) Install(ctx context.Context, m *Manifest) error {
	// Asked again here, so that no caller can install an older one.
	if !version.Newer(m.Version, u.Current) {
		return errors.New("not a newer version")
	}
	a, ok := m.Artifacts[runtime.GOOS+"-"+runtime.GOARCH]
	if !ok {
		return fmt.Errorf("the release has nothing for %s-%s", runtime.GOOS, runtime.GOARCH)
	}
	if a.Size <= 0 || a.Size > maxBinary {
		return errors.New("the release has an impossible size")
	}
	body, err := u.open(ctx, a.URL)
	if err != nil {
		return err
	}
	defer body.Close()
	suffix := ".new"
	if runtime.GOOS == "windows" {
		suffix = ".new.exe"
	}
	f, err := os.CreateTemp(filepath.Dir(u.Program), filepath.Base(u.Program)+".*"+suffix)
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(body, a.Size+1))
	if err == nil {
		err = f.Chmod(0o755)
	}
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	if n != a.Size || !strings.EqualFold(hex.EncodeToString(h.Sum(nil)), a.SHA256) {
		return errors.New("the download is not the file the release names; nothing was installed")
	}
	// It must run here and be what it says before it takes this one's place.
	said, err := exec.CommandContext(ctx, f.Name(), "version", "--short").Output()
	if err != nil || strings.TrimSpace(string(said)) != m.Version {
		return errors.New("the new version does not start on this machine; nothing was installed")
	}
	old := u.Program + ".old"
	_ = os.Remove(old)
	// A running program can be renamed on every system, and not overwritten on Windows.
	if err := os.Rename(u.Program, old); err != nil {
		return err
	}
	if err := os.Rename(f.Name(), u.Program); err != nil {
		_ = os.Rename(old, u.Program)
		return err
	}
	return nil
}
