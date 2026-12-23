// Package config keeps what the user set up on this machine, and the token the
// machine was given when it was paired. Both files are readable by their owner
// only: the first may hold the password of a NAS, the second opens the channel.
//
// Nothing PixelRoll's server sends can change either file.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

// Kinds of folder.
const (
	Local = "local"
	SMB   = "smb"
	SFTP  = "sftp"
)

// Folder is one place PixelRoll may use. The server knows its name, kind and
// whether it may be written to, and none of the rest.
type Folder struct {
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	ReadOnly bool   `json:"readOnly,omitempty"`
	// Path is a directory here, on the share, or on the SFTP server.
	Path string `json:"path"`
	// Host is host:port, for SMB and SFTP.
	Host     string `json:"host,omitempty"`
	Share    string `json:"share,omitempty"`
	User     string `json:"user,omitempty"`
	Domain   string `json:"domain,omitempty"`
	Password string `json:"password,omitempty"`
	KeyFile  string `json:"keyFile,omitempty"`
	// HostKey is the SFTP server's key as the user confirmed it ("ssh-ed25519 AAAA…").
	HostKey string `json:"hostKey,omitempty"`
	// ID is what the marker in the folder says; another disk in its place says something else.
	ID string `json:"id,omitempty"`
	// Above are the ids of PixelRoll's folders that this one was in when it was added.
	Above []string `json:"above,omitempty"`
}

// ML is the machine-learning server PixelRoll may ask, and the only address it may.
type ML struct {
	URL string `json:"url"`
}

// Transcode says whether this machine works on videos.
type Transcode struct {
	Enabled bool `json:"enabled"`
	// FFmpeg is the program; empty means the one on PATH.
	FFmpeg string `json:"ffmpeg,omitempty"`
	// WorkDir is where a video lies while it is worked on; empty means the system's temporary folder.
	WorkDir     string `json:"workDir,omitempty"`
	MaxMinutes  int    `json:"maxMinutes,omitempty"`
	MaxMemoryMB int    `json:"maxMemoryMb,omitempty"`
}

// Config is config.json.
type Config struct {
	Folders   []Folder  `json:"folders"`
	ML        *ML       `json:"ml,omitempty"`
	Transcode Transcode `json:"transcode"`
	// NoUpdates switches off updates that install themselves.
	NoUpdates bool `json:"noUpdates,omitempty"`
}

// Identity is identity.json: which server this machine belongs to, and its token.
type Identity struct {
	Server  string `json:"server"`
	AgentID string `json:"agentId"`
	Name    string `json:"name"`
	Token   string `json:"token"`
}

// Dir is the folder the files are in.
type Dir string

// ErrNotPaired means there is no identity.json.
var ErrNotPaired = errors.New("this machine is not paired yet: run \"pixelroll-agent pair\"")

// Default is PIXELROLL_AGENT_DIR, or the user's own configuration folder.
func Default() (Dir, error) {
	if d := os.Getenv("PIXELROLL_AGENT_DIR"); d != "" {
		return Dir(d), nil
	}
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return Dir(filepath.Join(base, "pixelroll-agent")), nil
}

func (d Dir) path(name string) string { return filepath.Join(string(d), name) }

// State is a file of the agent's own notes, such as known checksums.
func (d Dir) State(name string) string { return d.path(name) }

// ConfigPath is where config.json is.
func (d Dir) ConfigPath() string { return d.path("config.json") }

// Load reads config.json; a missing one is an empty one.
func (d Dir) Load() (*Config, error) {
	c := &Config{}
	if err := d.read("config.json", c); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	if err := c.Check(); err != nil {
		return nil, fmt.Errorf("%s: %w", d.ConfigPath(), err)
	}
	return c, nil
}

// Save writes config.json.
func (d Dir) Save(c *Config) error {
	if err := c.Check(); err != nil {
		return err
	}
	return d.write("config.json", c)
}

// Identity reads identity.json.
func (d Dir) Identity() (*Identity, error) {
	id := &Identity{}
	if err := d.read("identity.json", id); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, ErrNotPaired
		}
		return nil, err
	}
	if _, err := ServerURL(id.Server); err != nil {
		return nil, err
	}
	return id, nil
}

// SaveIdentity writes identity.json.
func (d Dir) SaveIdentity(id *Identity) error { return d.write("identity.json", id) }

// Forget removes identity.json.
func (d Dir) Forget() error {
	if err := os.Remove(d.path("identity.json")); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

func (d Dir) read(name string, into any) error {
	p := d.path(name)
	st, err := os.Stat(p)
	if err != nil {
		return err
	}
	// Windows keeps its own access lists; the user's profile is theirs there.
	if runtime.GOOS != "windows" && st.Mode().Perm()&0o077 != 0 {
		return fmt.Errorf("%s can be read by other users of this machine: run \"chmod 600 %s\"", p, p)
	}
	b, err := os.ReadFile(p)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(b, into); err != nil {
		// The decoder's own message can quote what it read, which may be a secret.
		return fmt.Errorf("%s is not valid JSON", p)
	}
	return nil
}

func (d Dir) write(name string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return d.WriteState(name, append(b, '\n'))
}

// WriteState replaces one of the agent's files at once, readable by its owner only.
func (d Dir) WriteState(name string, b []byte) error {
	if err := os.MkdirAll(string(d), 0o700); err != nil {
		return err
	}
	// CreateTemp makes the file with mode 0600.
	f, err := os.CreateTemp(string(d), name+".*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(b); err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), d.path(name))
}

// NameRE is what a folder may be called: PixelRoll sees this name.
var NameRE = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$`)

// Check refuses a configuration that could mean something else than it says.
func (c *Config) Check() error {
	seen := map[string]bool{}
	for _, f := range c.Folders {
		if !NameRE.MatchString(f.Name) {
			return fmt.Errorf("folder name %q: use lowercase letters, digits and dashes, at most 40", f.Name)
		}
		if seen[f.Name] {
			return fmt.Errorf("there are two folders called %q", f.Name)
		}
		seen[f.Name] = true
		if err := f.check(); err != nil {
			return fmt.Errorf("folder %q: %w", f.Name, err)
		}
	}
	if c.ML != nil {
		if _, err := MLURL(c.ML.URL); err != nil {
			return err
		}
	}
	return nil
}

func (f Folder) check() error {
	switch f.Kind {
	case Local:
		if !filepath.IsAbs(f.Path) {
			return errors.New("give the whole path, from the root")
		}
	case SMB:
		if f.Host == "" || f.Share == "" || strings.ContainsAny(f.Share, `/\`) {
			return errors.New("an SMB folder is //host/share or //host/share/folder")
		}
	case SFTP:
		if f.Host == "" || f.User == "" || !strings.HasPrefix(f.Path, "/") {
			return errors.New("an SFTP folder is user@host/path, with the whole path")
		}
		if f.HostKey == "" {
			return errors.New("the server's key is not confirmed; add the folder again")
		}
	default:
		return fmt.Errorf("unknown kind %q", f.Kind)
	}
	return nil
}

// ServerURL checks the address of a PixelRoll server: https, or this machine itself for development.
func ServerURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimRight(strings.TrimSpace(raw), "/"))
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("the server is an address such as https://photos.example.com")
	}
	if u.Scheme == "https" || (u.Scheme == "http" && loopback(u.Hostname())) {
		return u, nil
	}
	return nil, errors.New("the server's address must start with https://")
}

func loopback(host string) bool {
	ip := net.ParseIP(host)
	return host == "localhost" || (ip != nil && ip.IsLoopback())
}

// MLURL checks the address of the machine-learning server. It is usually on
// the home network, where http is usual.
func MLURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimRight(strings.TrimSpace(raw), "/"))
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("the machine-learning server is an address such as http://192.168.1.20:3003")
	}
	return u, nil
}
