package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"golang.org/x/term"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/channel"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/folder"
)

func init() {
	register("folder", "the folders PixelRoll may use: folder add|list|check|remove", runFolder)
	parts = append(parts, func(ctx context.Context, d config.Dir, c *config.Config, ch *channel.Client) (func(), error) {
		set, err := folder.NewSet(d, c.Folders)
		if err != nil {
			return nil, err
		}
		for _, f := range c.Folders {
			ch.Hello.Folders = append(ch.Hello.Folders, channel.Folder{Name: f.Name, Kind: f.Kind, ReadOnly: f.ReadOnly})
		}
		set.Register(ch)
		go set.Sweep(ctx)
		return set.Close, nil
	})
}

const folderUsage = `use one of:
  folder add NAME /path/to/folder              a folder on this computer
  folder add NAME //nas/share/folder --user ME an SMB share (it asks for the password)
  folder add NAME sftp://me@nas/path [--key FILE]
      --read-only       PixelRoll may read it and change nothing
      --with-files      add a folder PixelRoll may write to although there are files in it
  folder list
  folder check [NAME]
  folder remove NAME                           the files stay where they are`

func runFolder(ctx context.Context, d config.Dir, args []string) error {
	var readOnly, withFiles bool
	var user, domain, key, hostKey string
	fs, err := flags("folder", args, func(fs *flag.FlagSet) {
		fs.Usage = func() { fmt.Fprintln(os.Stderr, folderUsage) }
		fs.BoolVar(&readOnly, "read-only", false, "")
		fs.BoolVar(&withFiles, "with-files", false, "")
		fs.StringVar(&user, "user", "", "")
		fs.StringVar(&domain, "domain", "", "")
		fs.StringVar(&key, "key", "", "")
		fs.StringVar(&hostKey, "host-key", "", "")
	})
	if err != nil {
		return err
	}
	c, err := d.Load()
	if err != nil {
		return err
	}
	a := fs.Args()
	switch {
	case len(a) == 3 && a[0] == "add":
		if slices.ContainsFunc(c.Folders, func(f config.Folder) bool { return f.Name == a[1] }) {
			return fmt.Errorf("there is a folder called %q already", a[1])
		}
		f, err := place(a[1], a[2], user)
		if err != nil {
			return err
		}
		f.ReadOnly, f.Domain = readOnly, domain
		if key != "" {
			if f.KeyFile, err = filepath.Abs(key); err != nil {
				return err
			}
		}
		if f.Kind == config.SFTP {
			if f.HostKey, err = confirmHost(ctx, f.Host, hostKey); err != nil {
				return err
			}
		}
		if err := (&config.Config{Folders: []config.Folder{f}}).Check(); err != nil {
			return err
		}
		if f.Kind == config.SMB || (f.Kind == config.SFTP && f.KeyFile == "") {
			if f.Password, err = secret(fmt.Sprintf("Password of %s on %s (it stays on this computer): ", f.User, f.Host)); err != nil {
				return err
			}
		}
		if err := try(ctx, d, f, func(ctx context.Context, x *folder.Folder) error {
			empty, err := x.Empty(ctx)
			if err != nil {
				return err
			}
			if !empty && !readOnly && !withFiles {
				return errors.New("there are files in this folder already. PixelRoll could change or delete them. Give it an empty folder, or add --read-only, or --with-files if you mean it")
			}
			f.ID, err = x.Mark(ctx)
			if err != nil {
				return err
			}
			f.Above = folder.Above(ctx, f)
			for _, o := range c.Folders {
				if o.ID != "" && (o.ID == f.ID || slices.Contains(f.Above, o.ID) || slices.Contains(o.Above, f.ID)) {
					return fmt.Errorf("this folder and %q are the same, or one is in the other. Files in both would be one copy, not two", o.Name)
				}
			}
			return x.Check(ctx)
		}); err != nil {
			return err
		}
		c.Folders = append(c.Folders, f)
		if err := d.Save(c); err != nil {
			return err
		}
		fmt.Printf("Added. PixelRoll sees it as %q; add it there under Storage, Add storage, Home agent.\n", f.Name)
		return nil
	case len(a) == 1 && a[0] == "list":
		if len(c.Folders) == 0 {
			fmt.Println("PixelRoll may use no folder of this computer.")
		}
		for _, f := range c.Folders {
			may := "read and write"
			if f.ReadOnly {
				may = "read only"
			}
			fmt.Printf("%-20s %s (%s)\n", f.Name, where(f), may)
		}
		return nil
	case len(a) >= 1 && len(a) <= 2 && a[0] == "check":
		failed := false
		for _, f := range c.Folders {
			if len(a) == 2 && a[1] != f.Name {
				continue
			}
			err := try(ctx, d, f, func(ctx context.Context, x *folder.Folder) error { return x.Check(ctx) })
			if err != nil {
				failed = true
				fmt.Printf("%-20s %v\n", f.Name, err)
			} else {
				fmt.Printf("%-20s works\n", f.Name)
			}
		}
		if failed {
			return errors.New("not every folder works")
		}
		return nil
	case len(a) == 2 && a[0] == "remove":
		i := slices.IndexFunc(c.Folders, func(f config.Folder) bool { return f.Name == a[1] })
		if i < 0 {
			return fmt.Errorf("there is no folder called %q", a[1])
		}
		c.Folders = slices.Delete(c.Folders, i, i+1)
		if err := d.Save(c); err != nil {
			return err
		}
		fmt.Println("Removed. The files are where they were; PixelRoll cannot reach them any more.")
		return nil
	}
	return errors.New(folderUsage)
}

// place reads where a folder is, as people write it.
func place(name, at, user string) (config.Folder, error) {
	f := config.Folder{Name: name, User: user}
	port := func(host, usual string) string {
		if _, _, err := net.SplitHostPort(host); err == nil {
			return host
		}
		return net.JoinHostPort(strings.Trim(host, "[]"), usual)
	}
	smb := strings.TrimPrefix(at, "smb:")
	switch {
	case strings.HasPrefix(at, "sftp://"):
		host, path, _ := strings.Cut(strings.TrimPrefix(at, "sftp://"), "/")
		if u, h, ok := strings.Cut(host, "@"); ok {
			f.User, host = u, h
		}
		f.Kind, f.Host, f.Path = config.SFTP, port(host, "22"), "/"+path
	case strings.HasPrefix(smb, "//") || strings.HasPrefix(smb, `\\`):
		bits := strings.SplitN(strings.TrimLeft(strings.ReplaceAll(smb, `\`, "/"), "/"), "/", 3)
		if len(bits) < 2 {
			return f, errors.New("an SMB folder is //host/share or //host/share/folder")
		}
		f.Kind, f.Host, f.Share = config.SMB, port(bits[0], "445"), bits[1]
		if len(bits) == 3 {
			f.Path = strings.Trim(bits[2], "/")
		}
	default:
		abs, err := filepath.Abs(at)
		if err != nil {
			return f, err
		}
		f.Kind, f.Path = config.Local, abs
	}
	return f, nil
}

func where(f config.Folder) string {
	switch f.Kind {
	case config.SMB:
		return strings.TrimSuffix("//"+f.Host+"/"+f.Share+"/"+f.Path, "/")
	case config.SFTP:
		return "sftp://" + f.User + "@" + f.Host + f.Path
	}
	return f.Path
}

func try(ctx context.Context, d config.Dir, f config.Folder, do func(context.Context, *folder.Folder) error) error {
	set, err := folder.NewSet(d, []config.Folder{f})
	if err != nil {
		return err
	}
	defer set.Close()
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	return do(ctx, set.Get(f.Name))
}

// confirmHost has the user look at the SFTP server's key once. From then on only that key will do.
func confirmHost(ctx context.Context, host, given string) (string, error) {
	line, print, err := folder.HostKey(ctx, host)
	if err != nil {
		return "", err
	}
	if given != "" {
		if given != print {
			return "", fmt.Errorf("the server's key is %s, not %s", print, given)
		}
		return line, nil
	}
	fmt.Printf("The server's key is %s.\nCompare it with what \"ssh-keygen -lf\" says on the server. Is it the same? (yes/no) ", print)
	answer, _ := bufio.NewReader(os.Stdin).ReadString('\n')
	if strings.TrimSpace(strings.ToLower(answer)) != "yes" {
		return "", errors.New("nothing was added")
	}
	return line, nil
}

// secret asks for a password without showing it. It is no option, because
// options can be read by every user of the machine. PIXELROLL_AGENT_PASSWORD is for scripts.
func secret(question string) (string, error) {
	if p, ok := os.LookupEnv("PIXELROLL_AGENT_PASSWORD"); ok {
		return p, nil
	}
	in := int(os.Stdin.Fd())
	if !term.IsTerminal(in) {
		return "", errors.New("the password has to be typed in, or be in PIXELROLL_AGENT_PASSWORD")
	}
	fmt.Print(question)
	b, err := term.ReadPassword(in)
	fmt.Println()
	return string(b), err
}
