package folder

import (
	"bufio"
	"bytes"
	"encoding/json"
	"os"
	"sync"
	"time"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

// sums remembers the checksums of files that were read or written, so that
// asking for one does not read a whole video each time. A checksum holds while
// the file's size and time are the same, and for thirty days: then the file is
// read again, which is what finds a disk that rots.
type sums struct {
	dir config.Dir

	mu    sync.Mutex
	known map[string]sum
	file  *os.File
	lines int
}

type sum struct {
	Key      string `json:"k"`
	Size     int64  `json:"s"`
	Modified int64  `json:"m"`
	SHA256   string `json:"h,omitempty"`
	At       int64  `json:"t"`
}

const (
	sumsFile   = "checksums.jsonl"
	sumsFor    = 30 * 24 * time.Hour
	sumsAtMost = 2_000_000
)

func openSums(dir config.Dir) *sums {
	s := &sums{dir: dir, known: map[string]sum{}}
	b, err := os.ReadFile(dir.State(sumsFile))
	if err == nil {
		lines := bufio.NewScanner(bytes.NewReader(b))
		lines.Buffer(nil, 64<<10)
		for lines.Scan() {
			s.lines++
			var x sum
			// A line cut off by a crash is one checksum less.
			if json.Unmarshal(lines.Bytes(), &x) != nil || x.Key == "" {
				continue
			}
			if x.SHA256 == "" {
				delete(s.known, x.Key)
			} else {
				s.known[x.Key] = x
			}
		}
	}
	return s
}

func keyOf(folder, name string) string { return folder + "/" + name }

func (s *sums) get(folder, name string, e Entry) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	x, ok := s.known[keyOf(folder, name)]
	if !ok || x.Size != e.Size || x.Modified != e.Modified.UnixNano() || time.Since(time.Unix(x.At, 0)) > sumsFor {
		return ""
	}
	return x.SHA256
}

func (s *sums) put(folder, name string, e Entry, sha string) {
	s.add(sum{Key: keyOf(folder, name), Size: e.Size, Modified: e.Modified.UnixNano(), SHA256: sha, At: time.Now().Unix()})
}

func (s *sums) forget(folder, name string) {
	k := keyOf(folder, name)
	s.mu.Lock()
	_, known := s.known[k]
	s.mu.Unlock()
	if known {
		s.add(sum{Key: k})
	}
}

// add writes a line at the end of the file. These are notes: when they cannot
// be written, files are read again, and nothing else is lost.
func (s *sums) add(x sum) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if x.SHA256 == "" {
		delete(s.known, x.Key)
	} else if len(s.known) < sumsAtMost {
		s.known[x.Key] = x
	}
	if s.lines > 1000 && s.lines > 2*len(s.known) {
		s.rewrite()
		return
	}
	if s.file == nil {
		if os.MkdirAll(string(s.dir), 0o700) != nil {
			return
		}
		f, err := os.OpenFile(s.dir.State(sumsFile), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
		if err != nil {
			return
		}
		s.file = f
	}
	if b, err := json.Marshal(x); err == nil {
		_, _ = s.file.Write(append(b, '\n'))
		s.lines++
	}
}

func (s *sums) rewrite() {
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	for _, x := range s.known {
		_ = e.Encode(x)
	}
	s.shut()
	if s.dir.WriteState(sumsFile, b.Bytes()) == nil {
		s.lines = len(s.known)
	}
}

func (s *sums) shut() {
	if s.file != nil {
		s.file.Close()
		s.file = nil
	}
}

func (s *sums) close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.shut()
}
