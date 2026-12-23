package folder

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

// Servers for the tests. Samba and OpenSSH are used where they are installed;
// SFTP is always tested, against a small server in this process.

func freePort(t *testing.T) int {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

func waitFor(t *testing.T, address string) {
	for range 100 {
		if c, err := net.Dial("tcp", address); err == nil {
			c.Close()
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("no answer at " + address)
}

func program(t *testing.T, name string) string {
	for _, p := range []string{"/usr/sbin/" + name, "/usr/bin/" + name} {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	t.Skip(name + " is not installed")
	return ""
}

func start(t *testing.T, args ...string) {
	cmd := exec.Command(args[0], args[1:]...)
	out, _ := os.Create(filepath.Join(t.TempDir(), "log"))
	cmd.Stdout, cmd.Stderr = out, out
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cmd.Process.Kill()
		cmd.Wait()
		if b, _ := os.ReadFile(out.Name()); t.Failed() {
			t.Logf("%s", b[max(0, len(b)-3000):])
		}
	})
}

const testPassword = "conformance-secret"

// samba shares dir as "nas".
func samba(t *testing.T, dir string) config.Folder {
	smbd := program(t, "smbd")
	if os.Getuid() != 0 {
		t.Skip("smbd needs root")
	}
	state := t.TempDir()
	port := freePort(t)
	me, _ := user.Current()
	conf := filepath.Join(state, "smb.conf")
	os.WriteFile(conf, []byte(fmt.Sprintf(`[global]
server role = standalone server
smb ports = %d
interfaces = 127.0.0.1
bind interfaces only = yes
disable netbios = yes
passdb backend = smbpasswd:%[2]s/smbpasswd
private dir = %[2]s
lock directory = %[2]s
state directory = %[2]s
cache directory = %[2]s
pid directory = %[2]s
ncalrpc dir = %[2]s/ncalrpc
log file = %[2]s/log
load printers = no
server min protocol = SMB3
server smb encrypt = required
[nas]
path = %[3]s
read only = no
`, port, state, dir)), 0o600)
	add := exec.Command(program(t, "smbpasswd"), "-c", conf, "-L", "-a", "-s", me.Username)
	add.Stdin = strings.NewReader(testPassword + "\n" + testPassword + "\n")
	if out, err := add.CombinedOutput(); err != nil {
		t.Skipf("smbpasswd: %v %s", err, out)
	}
	start(t, smbd, "--foreground", "--no-process-group", "--configfile="+conf)
	address := fmt.Sprintf("127.0.0.1:%d", port)
	waitFor(t, address)
	return config.Folder{Name: "nas", Kind: config.SMB, Host: address, Share: "nas", User: me.Username, Password: testPassword}
}

func newKey(t *testing.T) (ssh.Signer, []byte) {
	_, private, _ := ed25519.GenerateKey(rand.Reader)
	s, err := ssh.NewSignerFromKey(private)
	if err != nil {
		t.Fatal(err)
	}
	block, _ := ssh.MarshalPrivateKey(private, "")
	return s, pem.EncodeToMemory(block)
}

func line(k ssh.PublicKey) string { return strings.TrimSpace(string(ssh.MarshalAuthorizedKey(k))) }

// openssh serves dir with the real sshd and a key.
func openssh(t *testing.T, dir string) config.Folder {
	sshd := program(t, "sshd")
	state := t.TempDir()
	host, hostPEM := newKey(t)
	mine, minePEM := newKey(t)
	at := func(name string, b []byte) string {
		p := filepath.Join(state, name)
		os.WriteFile(p, b, 0o600)
		return p
	}
	if os.Getuid() == 0 {
		os.MkdirAll("/run/sshd", 0o755)
	}
	port := freePort(t)
	me, _ := user.Current()
	conf := at("sshd_config", []byte(fmt.Sprintf("Port %d\nListenAddress 127.0.0.1\nHostKey %s\nAuthorizedKeysFile %s\nStrictModes no\nPermitRootLogin yes\nPasswordAuthentication no\nPidFile none\nUsePAM no\nSubsystem sftp internal-sftp\n", port, at("host", hostPEM), at("authorized", ssh.MarshalAuthorizedKey(mine.PublicKey())))))
	start(t, sshd, "-D", "-e", "-f", conf)
	address := fmt.Sprintf("127.0.0.1:%d", port)
	waitFor(t, address)
	return config.Folder{Name: "nas", Kind: config.SFTP, Host: address, User: me.Username, Path: dir, KeyFile: at("mine", minePEM), HostKey: line(host.PublicKey())}
}

// goSFTP serves dir from this process, with a password.
func goSFTP(t *testing.T, dir string) (config.Folder, func()) {
	host, _ := newKey(t)
	c := &ssh.ServerConfig{PasswordCallback: func(_ ssh.ConnMetadata, p []byte) (*ssh.Permissions, error) {
		if string(p) != testPassword {
			return nil, fmt.Errorf("no")
		}
		return nil, nil
	}}
	c.AddHostKey(host)
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	conns := make(chan net.Conn, 100)
	go func() {
		for {
			conn, err := l.Accept()
			if err != nil {
				return
			}
			conns <- conn
			go func() {
				_, chans, reqs, err := ssh.NewServerConn(conn, c)
				if err != nil {
					return
				}
				go ssh.DiscardRequests(reqs)
				for n := range chans {
					ch, reqs, err := n.Accept()
					if err != nil {
						return
					}
					go func() {
						for r := range reqs {
							r.Reply(r.Type == "subsystem", nil)
						}
					}()
					s, err := sftp.NewServer(ch)
					if err != nil {
						return
					}
					go func() { s.Serve(); ch.Close() }()
				}
			}()
		}
	}()
	cut := func() {
		for {
			select {
			case c := <-conns:
				c.Close()
			default:
				return
			}
		}
	}
	return config.Folder{Name: "nas", Kind: config.SFTP, Host: l.Addr().String(), User: "me", Path: dir, Password: testPassword, HostKey: line(host.PublicKey())}, cut
}
