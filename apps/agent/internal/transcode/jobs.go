package transcode

import (
	"bytes"
	"context"
	"crypto/sha1" // The checksum PixelRoll knows files by.
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"github.com/marvelvarghese/pixelroll/apps/agent/internal/channel"
	"github.com/marvelvarghese/pixelroll/apps/agent/internal/folder"
)

// Worker takes videos, one at a time, while the channel is open.
type Worker struct {
	Channel *channel.Client
	Tool    *Tool
	// Dir is the agent's own folder for videos that are being worked on. It is
	// emptied when the agent starts.
	Dir string
	// Every is how often it asks when there was nothing to do.
	Every time.Duration
	// Extend is how often a lease is renewed.
	Extend time.Duration

	busy  atomic.Bool
	pause time.Duration
}

const (
	jobsPath   = "/v1/agents/media-jobs"
	rangeBytes = 32 << 20
	keepFree   = 1 << 30
	// PixelRoll takes 95 MB; a larger wish is not believed.
	mostPlayback = 100 << 20
	// Between videos after one failed, doubled each time up to the last.
	firstPause = time.Minute
	lastPause  = time.Hour
)

type job struct {
	AssetID          string `json:"assetId"`
	Lease            string `json:"lease"`
	Mime             string `json:"mime"`
	SizeBytes        int64  `json:"sizeBytes"`
	Checksum         string `json:"checksum"`
	MaxPlaybackBytes int64  `json:"maxPlaybackBytes"`
}

// errLost means that the job is somebody else's now, or nobody's.
var errLost = errors.New("the job is not this agent's any more")

// failure is a reason that PixelRoll is told; final means that trying again would not help.
type failure struct {
	reason string
	final  bool
	err    error
}

func (f *failure) Error() string { return f.reason + ": " + f.err.Error() }

var idRE = regexp.MustCompile(`^ast_[0-9A-Z]{26}$`)

// Run works until ctx ends.
func (w *Worker) Run(ctx context.Context) {
	if err := w.empty(); err != nil {
		w.Channel.Log.Error("no videos: the folder to work in cannot be used", "why", err)
		return
	}
	defer w.empty()
	for wait := 5 * time.Second; ; {
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		if !w.Channel.Online() {
			wait = min(w.Every, 10*time.Second)
			continue
		}
		did, err := w.one(ctx)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			w.Channel.Log.Warn("no video was done", "why", err)
		}
		wait = w.next(did, err)
	}
}

// next is how long to wait before it asks again. A failure may well be this
// machine's: the other videos are not to use up their tries on it too.
func (w *Worker) next(did bool, err error) time.Duration {
	var f *failure
	if errors.As(err, &f) && !f.final {
		w.pause = max(firstPause, min(2*w.pause, lastPause))
		return w.pause
	}
	if !did {
		return w.Every
	}
	w.pause = 0
	return 0
}

func (w *Worker) empty() error {
	if err := os.RemoveAll(w.Dir); err != nil {
		return err
	}
	return os.MkdirAll(w.Dir, 0o700)
}

// Busy says whether a video is being worked on.
func (w *Worker) Busy() bool { return w.busy.Load() }

func (w *Worker) one(ctx context.Context) (bool, error) {
	var jobs []job
	if err := w.call(ctx, http.MethodPost, ":claim", map[string]int{"max": 1}, &jobs); err != nil {
		return false, err
	}
	if len(jobs) == 0 {
		return false, nil
	}
	j := jobs[0]
	// The id becomes part of an address; nothing here becomes part of a file's name.
	if !idRE.MatchString(j.AssetID) || j.SizeBytes <= 0 || j.MaxPlaybackBytes <= 0 {
		return false, errors.New("PixelRoll described a video in a way that makes no sense")
	}
	j.MaxPlaybackBytes = min(j.MaxPlaybackBytes, mostPlayback)
	w.busy.Store(true)
	defer w.busy.Store(false)
	began := time.Now()
	log := w.Channel.Log.With("video", j.AssetID)
	log.Info("working on a video", "mb", j.SizeBytes>>20)

	mine, stop := context.WithCancelCause(ctx)
	defer stop(nil)
	go w.renew(mine, stop, j)
	err := w.do(mine, j)
	if errors.Is(context.Cause(mine), errLost) || errors.Is(err, errLost) {
		log.Info("the video was taken away or changed meanwhile")
		return true, nil
	}
	if ctx.Err() != nil {
		// Stopped by its user: somebody else may have it at once.
		c, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		_ = w.act(c, j, "fail", map[string]any{"reason": "agent_stopped"})
		return false, ctx.Err()
	}
	if err != nil {
		f := &failure{reason: "agent_failed", err: err}
		errors.As(err, &f)
		// What only this machine is short of; PixelRoll does not hold it against the video.
		if folder.NoSpace(err) || folder.NoSpace(f.err) {
			f = &failure{"disk_full", false, f.err}
		} else if errors.Is(f.err, errNoTool) {
			f = &failure{"ffmpeg_missing", false, f.err}
		}
		if err := w.act(ctx, j, "fail", map[string]any{"reason": f.reason, "final": f.final}); err != nil {
			log.Warn("PixelRoll could not be told that the video failed", "why", err)
		}
		return true, f
	}
	log.Info("the video is done", "took", time.Since(began).Round(time.Second))
	return true, nil
}

func (w *Worker) renew(ctx context.Context, stop context.CancelCauseFunc, j job) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(w.Extend):
		}
		if err := w.act(ctx, j, "extend", nil); errors.Is(err, errLost) {
			stop(errLost)
			return
		}
	}
}

func (w *Worker) do(ctx context.Context, j job) error {
	demuxer := demuxers[strings.ToLower(strings.TrimSpace(strings.Split(j.Mime, ";")[0]))]
	if demuxer == "" {
		return &failure{"unsupported_format", true, fmt.Errorf("%.40q", j.Mime)}
	}
	if free, err := folder.FreeSpace(w.Dir); err == nil && j.SizeBytes > free-3*j.MaxPlaybackBytes-keepFree {
		return &failure{"disk_full", false, errors.New("there is no room for the video while it is worked on")}
	}
	dir, err := os.MkdirTemp(w.Dir, "video-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	in, still, play := filepath.Join(dir, "in"), filepath.Join(dir, "still.jpg"), filepath.Join(dir, "play.mp4")
	if err := w.fetch(ctx, j, in); err != nil {
		return err
	}
	v, err := w.Tool.probe(ctx, demuxer, in)
	if err != nil {
		return worse(err, "unreadable_video")
	}
	if err := w.Tool.still(ctx, demuxer, in, still, v); err != nil {
		return worse(err, "no_picture")
	}
	if err := w.send(ctx, j, "still", "image/jpeg", still); err != nil {
		return err
	}
	err = w.Tool.playback(ctx, demuxer, in, play, v, j.MaxPlaybackBytes)
	if errors.Is(err, ErrTooLong) {
		// The picture is worth having alone; the video plays from its original.
		w.Channel.Log.Info("the video is too long for a copy that small", "video", j.AssetID)
	} else if err != nil {
		return worse(err, "transcode_failed")
	} else if err := w.send(ctx, j, "playback", "video/mp4", play); err != nil {
		return err
	}
	return w.act(ctx, j, "complete", nil)
}

func worse(err error, reason string) error {
	if errors.Is(err, errTimeout) {
		return &failure{"took_too_long", true, err}
	}
	return &failure{reason, errors.Is(err, errNotVideo), err}
}

// fetch brings the original here in ranges, so that a cut costs one of them and
// not the whole file, and compares its checksum.
func (w *Worker) fetch(ctx context.Context, j job, to string) error {
	f, err := os.OpenFile(to, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	h := sha1.New()
	buf := make([]byte, 1<<20)
	tries := 0
	for at := int64(0); at < j.SizeBytes; {
		end := min(at+rangeBytes, j.SizeBytes)
		n, err := w.part(ctx, j, io.MultiWriter(f, h), at, end, buf)
		at += n
		if err == nil {
			tries = 0
			continue
		}
		if errors.Is(err, errLost) || ctx.Err() != nil {
			return err
		}
		if tries++; tries > 6 {
			return &failure{"download_failed", false, err}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second << tries):
		}
	}
	if hex.EncodeToString(h.Sum(nil)) != strings.ToLower(j.Checksum) {
		return &failure{"checksum_differs", false, errors.New("the video did not arrive as PixelRoll knows it")}
	}
	return nil
}

func (w *Worker) part(ctx context.Context, j job, to io.Writer, from, end int64, buf []byte) (int64, error) {
	req, err := w.Channel.Request(ctx, http.MethodGet, w.path(j, "original"), nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", from, end-1))
	res, err := w.Channel.HTTP.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	if err := status(res); err != nil {
		return 0, err
	}
	if res.StatusCode != http.StatusPartialContent && (from != 0 || end != j.SizeBytes) {
		return 0, errors.New("PixelRoll sent another part of the video than was asked for")
	}
	n, err := io.CopyBuffer(struct{ io.Writer }{to}, io.LimitReader(res.Body, end-from), buf)
	if err == nil && n < end-from {
		err = io.ErrUnexpectedEOF
	}
	return n, err
}

func (w *Worker) path(j job, part string) string {
	return jobsPath + "/" + j.AssetID + "/" + part + "?lease=" + url.QueryEscape(j.Lease)
}

func (w *Worker) send(ctx context.Context, j job, part, kind, file string) error {
	var last error
	for try := range 4 {
		if try > 0 {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(time.Second << (2 * try)):
			}
		}
		// The transport closes it.
		b, err := os.Open(file)
		if err != nil {
			return err
		}
		st, err := b.Stat()
		if err != nil {
			b.Close()
			return err
		}
		req, err := w.Channel.Request(ctx, http.MethodPut, w.path(j, part), b)
		if err != nil {
			b.Close()
			return err
		}
		req.ContentLength = st.Size()
		req.Header.Set("Content-Type", kind)
		res, err := w.Channel.HTTP.Do(req)
		if err == nil {
			err = status(res)
			code := res.StatusCode
			res.Body.Close()
			if err == nil || errors.Is(err, errLost) {
				return err
			}
			if code == http.StatusUnsupportedMediaType || code == http.StatusRequestEntityTooLarge {
				return &failure{part + "_refused", true, err}
			}
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		last = err
	}
	return &failure{"upload_failed", false, last}
}

func (w *Worker) act(ctx context.Context, j job, what string, more map[string]any) error {
	body := map[string]any{"lease": j.Lease}
	for k, v := range more {
		body[k] = v
	}
	return w.call(ctx, http.MethodPost, "/"+j.AssetID+":"+what, body, nil)
}

func (w *Worker) call(ctx context.Context, method, rest string, body, into any) error {
	b, err := json.Marshal(body)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	req, err := w.Channel.Request(ctx, method, jobsPath+rest, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := w.Channel.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if err := status(res); err != nil {
		return err
	}
	if into == nil {
		return nil
	}
	return json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&struct{ Data any }{into})
}

func status(res *http.Response) error {
	switch {
	case res.StatusCode/100 == 2:
		return nil
	case res.StatusCode == http.StatusConflict:
		return errLost
	}
	return fmt.Errorf("PixelRoll answered %d", res.StatusCode)
}
