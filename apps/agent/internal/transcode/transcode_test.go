package transcode

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/channel"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

func tool(t *testing.T) *Tool {
	t.Helper()
	x, err := Find(context.Background(), config.Transcode{})
	if err != nil {
		t.Skip(err)
	}
	return x
}

// clip makes a video with ffmpeg's own test picture.
func clip(t *testing.T, name string, args ...string) string {
	t.Helper()
	to := filepath.Join(t.TempDir(), name)
	all := append([]string{"-v", "error", "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=60:duration=3", "-f", "lavfi", "-i", "sine=duration=3"}, args...)
	if out, err := exec.Command("ffmpeg", append(all, to)...).CombinedOutput(); err != nil {
		t.Fatalf("%v %s", err, out)
	}
	return to
}

func said(t *testing.T, file string, entries string) string {
	t.Helper()
	out, err := exec.Command("ffprobe", "-v", "error", "-show_entries", entries, "-of", "compact", file).CombinedOutput()
	if err != nil {
		t.Fatalf("%v %s", err, out)
	}
	return string(out)
}

func TestMakesAPictureAndACopy(t *testing.T) {
	x := tool(t)
	in := clip(t, "in.mov", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-metadata", "location=+48.8584+002.2945/", "-metadata", "com.apple.quicktime.location.ISO6709=+48.8584+002.2945/", "-metadata", "creation_time=2024-01-01T00:00:00Z", "-movflags", "use_metadata_tags")
	if !strings.Contains(said(t, in, "format_tags"), "48.8584") {
		t.Fatal("the test's own video has no place in it")
	}
	ctx := context.Background()
	v, err := x.probe(ctx, "mov", in)
	if err != nil || v.seconds < 2.9 || !v.sound || v.hdr {
		t.Fatal(v, err)
	}
	dir := t.TempDir()
	still, play := filepath.Join(dir, "still.jpg"), filepath.Join(dir, "play.mp4")
	if err := x.still(ctx, "mov", in, still, v); err != nil {
		t.Fatal(err)
	}
	if s := said(t, still, "stream=codec_name,width,height"); !strings.Contains(s, "mjpeg|width=1920|height=1080") {
		t.Error(s)
	}
	if err := x.playback(ctx, "mov", in, play, v, 95<<20); err != nil {
		t.Fatal(err)
	}
	s := said(t, play, "stream=codec_name,width,height,r_frame_rate,pix_fmt:format_tags:stream_tags")
	for _, want := range []string{"h264", "aac", "width=1280|height=720", "yuv420p", "30/1"} {
		if !strings.Contains(s, want) {
			t.Errorf("no %s in %s", want, s)
		}
	}
	b, _ := os.ReadFile(play)
	for _, never := range []string{"48.8584", "ISO6709", "2024", "Lavf"} {
		if strings.Contains(string(b), never) {
			t.Errorf("the copy holds %q", never)
		}
	}
	if strings.Index(string(b), "moov") > strings.Index(string(b), "mdat") || strings.Contains(string(b), "moof") {
		t.Error("its beginning is not first")
	}
}

func TestKeepsWithinTheSize(t *testing.T) {
	x := tool(t)
	in := clip(t, "in.mp4", "-c:v", "libx264", "-preset", "ultrafast", "-an")
	v, _ := x.probe(context.Background(), "mov", in)
	to := filepath.Join(t.TempDir(), "out.mp4")
	const most = 200_000
	if err := x.playback(context.Background(), "mov", in, to, v, most); err != nil && !errors.Is(err, ErrTooLong) {
		t.Fatal(err)
	} else if st, _ := os.Stat(to); err == nil && st.Size() > most {
		t.Error(st.Size())
	}
	for _, c := range []struct {
		secs    float64
		longest int
		err     error
	}{{60, 1280, nil}, {900, 854, nil}, {3000, 426, nil}, {36000, 0, ErrTooLong}, {0, 0, errNotVideo}} {
		bits, longest, err := plan(c.secs, true, 95<<20, 0.9)
		if longest != c.longest || !errors.Is(err, c.err) || (err == nil && float64(bits+audioBits)*c.secs/8 > 95<<20) {
			t.Error(c, bits, longest, err)
		}
	}
}

// What calls itself a video may be a list of other files or addresses.
func TestAVideoCannotNameOtherFiles(t *testing.T) {
	x := tool(t)
	asked := false
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { asked = true }))
	defer srv.Close()
	secret := clip(t, "secret.mp4", "-c:v", "libx264", "-preset", "ultrafast", "-an")
	dir := t.TempDir()
	for name, text := range map[string]string{
		"hls":     "#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:3,\nfile://" + secret + "\n#EXTINF:3,\n" + srv.URL + "/x.ts\n#EXT-X-ENDLIST\n",
		"concat":  "ffconcat version 1.0\nfile '" + secret + "'\n",
		"address": srv.URL + "/x.mp4",
	} {
		in := filepath.Join(dir, name)
		os.WriteFile(in, []byte(text), 0o600)
		kinds := map[string]bool{}
		for _, d := range demuxers {
			kinds[d] = true
		}
		for d := range kinds {
			if v, err := x.probe(context.Background(), d, in); err == nil && v.seconds > 0 {
				t.Errorf("%s was read as %s: %+v", name, d, v)
			}
			if err := x.still(context.Background(), d, in, filepath.Join(dir, "out.jpg"), &video{seconds: 1}); err == nil {
				t.Errorf("%s gave a picture as %s", name, d)
			}
		}
	}
	if asked {
		t.Error("something was fetched from the network")
	}
	for _, d := range demuxers {
		if slices.Contains([]string{"hls", "concat", "dash", "image2", "lavfi", "mpegts_raw"}, d) {
			t.Error(d)
		}
	}
}

func TestLimits(t *testing.T) {
	x := tool(t)
	in := clip(t, "in.mp4", "-c:v", "libx264", "-preset", "ultrafast", "-an")
	v := &video{seconds: 3}
	to := filepath.Join(t.TempDir(), "out.mp4")
	short := *x
	short.limit = 20 * time.Millisecond
	if err := short.playback(context.Background(), "mov", in, to, v, 95<<20); !errors.Is(err, errTimeout) {
		t.Error("time:", err)
	}
	if runtime.GOOS != "linux" {
		return
	}
	small := *x
	small.memory = 16 << 20
	if err := small.playback(context.Background(), "mov", in, to, v, 95<<20); err == nil {
		t.Error("it had more memory than it may")
	}
	if _, err := x.run(context.Background(), time.Minute, 1000, x.ffmpeg, []string{"-v", "error", "-y", "-i", in, "-c", "copy", to}); err == nil {
		t.Error("it wrote more than it may")
	}
}

// pixelroll stands in for the routes of media-jobs.ts.
type pixelroll struct {
	mu     sync.Mutex
	video  []byte
	job    map[string]any
	given  bool
	log    []string
	bodies map[string][]byte
	each   func(what string, w http.ResponseWriter, r *http.Request) bool
}

func (p *pixelroll) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	what := r.URL.Path[strings.LastIndexAny(r.URL.Path, "/:")+1:]
	body, _ := io.ReadAll(r.Body)
	p.mu.Lock()
	defer p.mu.Unlock()
	p.log = append(p.log, what)
	p.bodies[what] = body
	if p.each != nil && p.each(what, w, r) {
		return
	}
	switch what {
	case "claim":
		jobs := []any{}
		if !p.given {
			p.given = true
			jobs = append(jobs, p.job)
		}
		json.NewEncoder(w).Encode(map[string]any{"data": jobs})
	case "original":
		var from, to int
		fmt.Sscanf(r.Header.Get("Range"), "bytes=%d-%d", &from, &to)
		w.WriteHeader(http.StatusPartialContent)
		w.Write(p.video[from : to+1])
	default:
		io.WriteString(w, `{"data":{}}`)
	}
}

func work(t *testing.T, mime string, b []byte) (*pixelroll, *Worker) {
	t.Helper()
	h := sha1.Sum(b)
	p := &pixelroll{video: b, bodies: map[string][]byte{}, job: map[string]any{"assetId": "ast_" + strings.Repeat("0", 26), "lease": "l", "mime": mime, "sizeBytes": len(b), "checksum": hex.EncodeToString(h[:]), "maxPlaybackBytes": 95 << 20}}
	srv := httptest.NewServer(p)
	t.Cleanup(srv.Close)
	u, _ := url.Parse(srv.URL)
	w := &Worker{Channel: channel.New(u, "t", slog.New(slog.DiscardHandler)), Tool: tool(t), Dir: filepath.Join(t.TempDir(), "work"), Every: time.Minute, Extend: time.Minute}
	if err := w.empty(); err != nil {
		t.Fatal(err)
	}
	return p, w
}

func TestAJob(t *testing.T) {
	b, _ := os.ReadFile(clip(t, "in.mp4", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac"))
	p, w := work(t, "video/mp4", b)
	cut := true
	p.each = func(what string, w http.ResponseWriter, r *http.Request) bool {
		if what == "original" && cut {
			// Half a range, and the line is cut.
			cut = false
			w.Header().Set("Content-Length", fmt.Sprint(len(b)))
			w.WriteHeader(http.StatusPartialContent)
			w.Write(b[:len(b)/2])
			return true
		}
		return false
	}
	if did, err := w.one(context.Background()); !did || err != nil {
		t.Fatal(did, err)
	}
	if !slices.Equal(p.log, []string{"claim", "original", "original", "still", "playback", "complete"}) {
		t.Error(p.log)
	}
	if !strings.HasPrefix(string(p.bodies["still"]), "\xff\xd8") || !strings.Contains(string(p.bodies["playback"][:12]), "ftyp") {
		t.Error("other files")
	}
	if left, _ := os.ReadDir(w.Dir); len(left) != 0 {
		t.Error("left", left)
	}
	if did, err := w.one(context.Background()); did || err != nil {
		t.Error("nothing to do:", did, err)
	}
}

func TestJobsThatFail(t *testing.T) {
	good, _ := os.ReadFile(clip(t, "in.mp4", "-c:v", "libx264", "-preset", "ultrafast", "-an"))
	for name, c := range map[string]struct {
		mime, body string
		change     func(p *pixelroll)
		reason     string
		final      bool
	}{
		"a playlist":        {"application/vnd.apple.mpegurl", "#EXTM3U", nil, "unsupported_format", true},
		"rubbish":           {"video/mp4", strings.Repeat("rubbish", 1000), nil, "unreadable_video", false},
		"another checksum":  {"video/mp4", string(good), func(p *pixelroll) { p.job["checksum"] = "00" }, "checksum_differs", false},
		"a refused picture": {"video/mp4", string(good), func(p *pixelroll) { p.each = refuse("still", 415) }, "still_refused", true},
	} {
		p, w := work(t, c.mime, []byte(c.body))
		if c.change != nil {
			c.change(p)
		}
		var f *failure
		if _, err := w.one(context.Background()); !errors.As(err, &f) {
			t.Errorf("%s: %v", name, err)
		}
		var said struct {
			Reason string
			Final  bool
		}
		json.Unmarshal(p.bodies["fail"], &said)
		if said.Reason != c.reason || said.Final != c.final || slices.Contains(p.log, "complete") {
			t.Errorf("%s: %+v %v", name, said, p.log)
		}
	}
	// Somebody else's by now: it is dropped, and nothing more is said about it.
	p, w := work(t, "video/mp4", good)
	p.each = refuse("still", 409)
	if _, err := w.one(context.Background()); err != nil || slices.Contains(p.log, "fail") || slices.Contains(p.log, "playback") {
		t.Error(err, p.log)
	}
	p, w = work(t, "video/mp4", good)
	p.job["assetId"] = "../../self"
	if _, err := w.one(context.Background()); err == nil || len(p.log) != 1 {
		t.Error("a strange id", p.log)
	}
}

func refuse(what string, status int) func(string, http.ResponseWriter, *http.Request) bool {
	return func(is string, w http.ResponseWriter, _ *http.Request) bool {
		if is == what {
			w.WriteHeader(status)
		}
		return is == what
	}
}

func TestALostLeaseStopsTheWork(t *testing.T) {
	p, w := work(t, "video/mp4", make([]byte, 1000))
	w.Extend = 10 * time.Millisecond
	block := make(chan struct{})
	p.each = func(what string, rw http.ResponseWriter, r *http.Request) bool {
		if what == "original" {
			p.mu.Unlock()
			select {
			case <-r.Context().Done():
			case <-block:
			}
			p.mu.Lock()
			return true
		}
		if what == "extend" {
			rw.WriteHeader(409)
			return true
		}
		return false
	}
	defer close(block)
	began := time.Now()
	if did, err := w.one(context.Background()); !did || err != nil || time.Since(began) > 5*time.Second {
		t.Error(did, err, time.Since(began))
	}
}

// A disk that is full for a while must not use up every video's tries.
func TestWaitsAfterAFailure(t *testing.T) {
	p, w := work(t, "video/mp4", []byte("x"))
	p.job["sizeBytes"] = int64(1) << 62
	did, err := w.one(context.Background())
	if !strings.Contains(string(p.bodies["fail"]), "disk_full") {
		t.Error(string(p.bodies["fail"]))
	}
	if a, b := w.next(did, err), w.next(did, err); a != firstPause || b != 2*a {
		t.Error(a, b)
	}
	for range 20 {
		w.next(did, err)
	}
	if a := w.next(did, err); a != lastPause {
		t.Error(a)
	}
	// A video that can never be done says nothing about the next.
	if a := w.next(true, &failure{"unsupported_format", true, err}); a != 0 {
		t.Error(a)
	}
	if a, b := w.next(false, nil), w.next(did, err); a != w.Every || b != firstPause {
		t.Error(a, b)
	}
}

func TestBelievesNoWish(t *testing.T) {
	good, _ := os.ReadFile(clip(t, "in.mp4", "-c:v", "libx264", "-preset", "ultrafast", "-an"))
	p, w := work(t, "video/mp4", good)
	p.job["maxPlaybackBytes"] = int64(1)<<62 + 1
	if _, err := w.one(context.Background()); err != nil || !slices.Contains(p.log, "complete") {
		t.Error(err, p.log)
	}
	w.Tool.ffprobe = filepath.Join(t.TempDir(), "gone")
	p, w2 := work(t, "video/mp4", good)
	w2.Tool = w.Tool
	w2.one(context.Background())
	if !strings.Contains(string(p.bodies["fail"]), "ffmpeg_missing") {
		t.Error(string(p.bodies["fail"]))
	}
}
