// Package transcode works on videos that are too large for PixelRoll: it takes
// a picture from them and makes a copy that plays everywhere, with the ffmpeg
// on this machine.
//
// A video comes from somewhere else and is not to be trusted, and neither are
// PixelRoll's words about it. ffmpeg is started directly, never through a shell,
// with arguments that are written down here; only numbers in them change. It is
// told which kind of file it gets, so that a "video" that is a playlist cannot
// have it open other files, and that it may use files and no network. It has a
// limit on time, and on Linux on memory and on what it writes.
package transcode

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/config"
)

// demuxers is the kind of file for each type of video PixelRoll takes. None of them names other files.
var demuxers = map[string]string{
	"video/mp4": "mov", "video/quicktime": "mov", "video/x-m4v": "mov", "video/3gpp": "mov", "video/3gpp2": "mov",
	"video/x-matroska": "matroska", "video/webm": "matroska", "video/x-msvideo": "avi", "video/avi": "avi",
	"video/mp2t": "mpegts", "video/mpeg": "mpeg", "video/x-ms-wmv": "asf", "video/x-ms-asf": "asf", "video/x-flv": "flv",
}

// encoders for H.264, the best first. Each comes with its own arguments.
var encoders = []struct {
	name string
	args []string
}{
	{"libx264", []string{"-preset", "veryfast", "-profile:v", "high"}},
	{"h264_videotoolbox", nil},
	{"h264_mf", nil},
	{"libopenh264", nil},
}

const (
	defaultMinutes = 240
	defaultMemory  = 4096
	audioBits      = 96_000
	mostBits       = 2_500_000
	leastBits      = 120_000
)

// Tool is the ffmpeg of this machine.
type Tool struct {
	ffmpeg, ffprobe string
	encoder         int
	tonemap         bool
	limit           time.Duration
	memory          int64
}

// Find looks for ffmpeg and what is needed of it.
func Find(ctx context.Context, c config.Transcode) (*Tool, error) {
	name := c.FFmpeg
	if name == "" {
		name = "ffmpeg"
	}
	p, err := exec.LookPath(name)
	if err != nil {
		return nil, errors.New("ffmpeg is not installed, or not where it is looked for")
	}
	if p, err = filepath.Abs(p); err != nil {
		return nil, err
	}
	t := &Tool{ffmpeg: p, encoder: -1, limit: time.Duration(c.MaxMinutes) * time.Minute, memory: int64(c.MaxMemoryMB) << 20}
	if t.limit <= 0 {
		t.limit = defaultMinutes * time.Minute
	}
	if t.memory <= 0 {
		t.memory = defaultMemory << 20
	}
	ext := ""
	if runtime.GOOS == "windows" {
		ext = ".exe"
	}
	t.ffprobe = filepath.Join(filepath.Dir(p), "ffprobe"+ext)
	if _, err := os.Stat(t.ffprobe); err != nil {
		if t.ffprobe, err = exec.LookPath("ffprobe"); err != nil {
			return nil, errors.New("ffprobe, which comes with ffmpeg, is not beside it")
		}
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	have, err := exec.CommandContext(ctx, t.ffmpeg, "-hide_banner", "-encoders").Output()
	if err != nil {
		return nil, fmt.Errorf("ffmpeg does not start: %w", err)
	}
	for i, e := range encoders {
		if bytes.Contains(have, []byte(" "+e.name+" ")) {
			t.encoder = i
			break
		}
	}
	if t.encoder < 0 || !bytes.Contains(have, []byte(" aac ")) {
		return nil, errors.New("this ffmpeg cannot make H.264 with AAC")
	}
	filters, _ := exec.CommandContext(ctx, t.ffmpeg, "-hide_banner", "-filters").Output()
	t.tonemap = bytes.Contains(filters, []byte(" zscale ")) && bytes.Contains(filters, []byte(" tonemap "))
	return t, nil
}

// video is what ffprobe says of a file.
type video struct {
	seconds float64
	sound   bool
	hdr     bool
}

// input is how every program here is told to read the video.
func input(demuxer, file string) []string {
	return []string{"-protocol_whitelist", "file", "-f", demuxer, "-i", "file:" + file}
}

func (t *Tool) probe(ctx context.Context, demuxer, file string) (*video, error) {
	args := append([]string{"-v", "error", "-print_format", "json", "-show_entries", "format=duration:stream=codec_type,color_transfer:stream_disposition=attached_pic"}, input(demuxer, file)...)
	out, err := t.run(ctx, 5*time.Minute, 1<<20, t.ffprobe, args)
	if err != nil {
		return nil, err
	}
	var said struct {
		Format  struct{ Duration string }
		Streams []struct {
			CodecType     string `json:"codec_type"`
			ColorTransfer string `json:"color_transfer"`
			Disposition   struct {
				AttachedPic int `json:"attached_pic"`
			}
		}
	}
	if err := json.Unmarshal(out, &said); err != nil {
		return nil, errNotVideo
	}
	v := &video{}
	seen := false
	for _, s := range said.Streams {
		if s.CodecType == "video" && s.Disposition.AttachedPic == 0 && !seen {
			seen = true
			v.hdr = s.ColorTransfer == "smpte2084" || s.ColorTransfer == "arib-std-b67"
		}
		v.sound = v.sound || s.CodecType == "audio"
	}
	v.seconds, _ = strconv.ParseFloat(said.Format.Duration, 64)
	if !seen {
		return nil, errNotVideo
	}
	return v, nil
}

var errNotVideo = errors.New("there is no video in the file")

// within makes a picture no larger than this on its longer side, upright, and in ordinary colours.
func (t *Tool) within(v *video, longest int) string {
	n := strconv.Itoa(longest)
	f := "scale=w='min(" + n + ",iw)':h='min(" + n + ",ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"
	if v.hdr && t.tonemap {
		f += ",zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv"
	}
	return f + ",format=yuv420p,setsar=1"
}

func seconds(s float64) string { return strconv.FormatFloat(s, 'f', 3, 64) }

var quiet = []string{"-hide_banner", "-nostdin", "-nostats", "-v", "error", "-y"}

// still writes one picture as a JPEG.
func (t *Tool) still(ctx context.Context, demuxer, file, to string, v *video) error {
	var last error
	// Not the first moment, which is often black or a hand over the lens; the first when there is no other.
	for _, at := range []float64{min(v.seconds*0.1, 10), 0} {
		args := append(append([]string{}, quiet...), "-ss", seconds(at))
		args = append(args, input(demuxer, file)...)
		args = append(args, "-map", "0:V:0", "-frames:v", "1", "-vf", t.within(v, 2160), "-map_metadata", "-1", "-c:v", "mjpeg", "-q:v", "3", "-f", "image2", "-update", "1", to)
		_, last = t.run(ctx, 10*time.Minute, 20<<20, t.ffmpeg, args)
		if st, err := os.Stat(to); last == nil && err == nil && st.Size() > 0 {
			return nil
		}
		if last == nil {
			last = errNotVideo
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
	}
	return last
}

// ErrTooLong means that no copy small enough would be worth looking at.
var ErrTooLong = errors.New("the video is too long for a copy of that size")

// plan is the bits per second and the size of the picture for a copy that has to fit.
func plan(secs float64, sound bool, most int64, share float64) (bits, longest int, err error) {
	if secs <= 0 {
		return 0, 0, errNotVideo
	}
	room := float64(most) * 8 * share / secs
	if sound {
		room -= audioBits
	}
	bits = min(int(room), mostBits)
	switch {
	case bits < leastBits:
		return 0, 0, ErrTooLong
	case bits < 300_000:
		return bits, 426, nil
	case bits < 900_000:
		return bits, 854, nil
	}
	return bits, 1280, nil
}

// playback writes the copy that plays everywhere: a whole MP4 with H.264 and
// AAC, the beginning first, and nothing else from the original: no place, no
// date, no chapters, no subtitles.
func (t *Tool) playback(ctx context.Context, demuxer, file, to string, v *video, most int64) error {
	for _, share := range []float64{0.9, 0.6} {
		bits, longest, err := plan(v.seconds, v.sound, most, share)
		if err != nil {
			return err
		}
		e := encoders[t.encoder]
		n := strconv.Itoa
		args := append(append([]string{}, quiet...), "-threads", n(max(1, runtime.NumCPU()/2)))
		args = append(args, input(demuxer, file)...)
		args = append(args, "-map", "0:V:0", "-map", "0:a:0?", "-sn", "-dn", "-map_metadata", "-1", "-map_metadata:s", "-1", "-map_chapters", "-1", "-vf", t.within(v, longest), "-fpsmax", "30", "-c:v", e.name)
		args = append(args, e.args...)
		args = append(args, "-b:v", n(bits), "-maxrate", n(bits*3/2), "-bufsize", n(bits*3), "-threads", n(max(1, runtime.NumCPU()/2)),
			"-c:a", "aac", "-b:a", n(audioBits), "-ac", "2", "-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact", "-movflags", "+faststart", "-f", "mp4", to)
		// Room for the second pass over the file that puts its beginning first.
		_, err = t.run(ctx, t.limit, 2*most, t.ffmpeg, args)
		if err != nil {
			return err
		}
		if st, err := os.Stat(to); err != nil {
			return err
		} else if st.Size() <= most {
			return nil
		}
	}
	return ErrTooLong
}

// tail keeps the end of what a program says.
type tail struct{ b []byte }

func (t *tail) Write(p []byte) (int, error) {
	t.b = append(t.b, p...)
	if len(t.b) > 2000 {
		t.b = append([]byte(nil), t.b[len(t.b)-2000:]...)
	}
	return len(p), nil
}

// errNoTool means that ffmpeg is not there any more, which is no video's fault.
var errNoTool = errors.New("ffmpeg cannot be started")

// errTimeout means that the program was stopped after its time.
var errTimeout = errors.New("it took too long and was stopped")

func (t *Tool) run(ctx context.Context, limit time.Duration, mayWrite int64, program string, args []string) ([]byte, error) {
	limited, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	cmd := exec.CommandContext(limited, program, args...)
	// Nothing of the agent's own environment: some of ffmpeg's settings are read from it.
	cmd.Env = bare()
	cmd.Dir = os.TempDir()
	var out bytes.Buffer
	said := &tail{}
	cmd.Stdout, cmd.Stderr = &out, said
	cmd.WaitDelay = 5 * time.Second
	err := start(cmd, t.memory, mayWrite)
	if err == nil {
		return out.Bytes(), nil
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if limited.Err() != nil {
		return nil, errTimeout
	}
	if errors.Is(err, exec.ErrNotFound) || errors.Is(err, fs.ErrNotExist) || errors.Is(err, fs.ErrPermission) {
		return nil, errNoTool
	}
	return nil, fmt.Errorf("%s: %w: %s", filepath.Base(program), err, strings.TrimSpace(string(said.b)))
}

func bare() []string {
	var out []string
	for _, k := range []string{"PATH", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP", "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH"} {
		if v, ok := os.LookupEnv(k); ok {
			out = append(out, k+"="+v)
		}
	}
	return out
}
