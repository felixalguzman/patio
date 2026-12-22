package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os/exec"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/icholy/digest"
)

type interval struct {
	Begin, End int64
	RecordType int
}
type timeline struct {
	Coverage          [][2]int64            `json:"coverage"`
	Tags              map[string][][2]int64 `json:"tags"`
	PeopleUnavailable bool                  `json:"peopleUnavailable"`
}
type archive struct {
	cfg         Config
	client      *http.Client
	slots       chan struct{}
	searches    chan struct{}
	mu          sync.Mutex
	cancelThumb context.CancelFunc
	waiting     int
}

func newArchive(c Config) *archive {
	transport := &digest.Transport{Username: c.Username, Password: c.Password, Transport: &http.Transport{MaxIdleConnsPerHost: 2, IdleConnTimeout: 30 * time.Second}}
	sizes := map[string]int{}
	limit := 1
	for _, cam := range c.Cameras {
		for _, g := range cam.Groups {
			if g != "" {
				sizes[g]++
				limit = min(3, max(limit, sizes[g]))
			}
		}
	}
	return &archive{cfg: c, slots: make(chan struct{}, limit), searches: make(chan struct{}, 1), client: &http.Client{Transport: transport, Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}

func (a *archive) records(ctx context.Context, n int, lo, hi int64, people bool, depth int) ([]interval, error) {
	path := fmt.Sprintf("Media/Video/Streams/0/Records?Begin=%d&End=%d&Limit=100&Offset=0", lo, hi)
	if people {
		path = fmt.Sprintf("Media/Private/Record/Target?Begin=%d&End=%d&Types=8", lo, hi)
	}
	req, err := http.NewRequestWithContext(ctx, "GET", fmt.Sprintf("http://%s/LAPI/V1.0/Channels/%d/%s", a.cfg.Host, n, path), nil)
	if err != nil {
		return nil, err
	}
	r, err := a.client.Do(req)
	if err != nil {
		return nil, err
	}
	var body struct {
		Response struct {
			ResponseCode *int
			Data         struct {
				Nums        *int
				RecordInfos []interval
			}
		}
	}
	err = json.NewDecoder(io.LimitReader(r.Body, 2<<20)).Decode(&body)
	r.Body.Close()
	d := body.Response.Data
	if err != nil || r.StatusCode != 200 || body.Response.ResponseCode == nil || *body.Response.ResponseCode != 0 || d.Nums == nil || *d.Nums != len(d.RecordInfos) {
		return nil, errors.New("incomplete index")
	}
	// Some recorders ignore pagination. Bisect a full page and clip both halves.
	if len(d.RecordInfos) >= 100 {
		if depth >= 7 || hi-lo < 2 {
			return nil, errors.New("too many segments")
		}
		mid := (lo + hi) / 2
		left, e := a.records(ctx, n, lo, mid, people, depth+1)
		if e != nil {
			return nil, e
		}
		right, e := a.records(ctx, n, mid+1, hi, people, depth+1)
		return append(left, right...), e
	}
	var out []interval
	for _, v := range d.RecordInfos {
		if v.Begin <= 0 || v.End < v.Begin || v.Begin > hi || v.End < lo {
			continue
		}
		if people {
			// The pedestrian index timestamps the detection at the end of its interval.
			if v.End < lo || v.End > hi {
				continue
			}
			v.Begin = v.End
		} else {
			v.Begin = max(v.Begin, lo)
			v.End = min(v.End, hi)
		}
		out = append(out, v)
	}
	return out, nil
}
func merge(spans [][2]int64, gap int64) [][2]int64 {
	sort.Slice(spans, func(i, j int) bool { return spans[i][0] < spans[j][0] })
	out := spans[:0]
	for _, v := range spans {
		if l := len(out); l > 0 && v[0] <= out[l-1][1]+gap {
			out[l-1][1] = max(v[1], out[l-1][1])
		} else {
			out = append(out, v)
		}
	}
	return out
}
func buildTimeline(rows, people []interval) timeline {
	result := timeline{Coverage: [][2]int64{}, Tags: map[string][][2]int64{}}
	masks := map[string]int{"motion": 4, "alarm": 8, "loss": 16, "audio": 32, "face": 256, "line": 512, "intrusion": 1024}
	for _, row := range rows {
		v := [2]int64{row.Begin, row.End}
		result.Coverage = append(result.Coverage, v)
		for k, m := range masks {
			if row.RecordType&m != 0 {
				result.Tags[k] = append(result.Tags[k], v)
			}
		}
	}
	result.Coverage = merge(result.Coverage, 1)
	for _, row := range people {
		result.Tags["person"] = append(result.Tags["person"], [2]int64{row.End, row.End})
	}
	for k, spans := range result.Tags {
		gap := int64(1)
		if k == "person" {
			gap = 0
		}
		result.Tags[k] = merge(spans, gap)
	}
	return result
}
func (a *archive) query(w http.ResponseWriter, r *http.Request) {
	n, e := strconv.Atoi(r.PathValue("channel"))
	lo, e1 := strconv.ParseInt(r.URL.Query().Get("from"), 10, 64)
	hi, e2 := strconv.ParseInt(r.URL.Query().Get("to"), 10, 64)
	now := time.Now().Unix()
	if e != nil || !allows(a.cfg.Cameras, fmt.Sprint(n, "hd")) || e1 != nil || e2 != nil || lo <= 0 || lo >= now || hi <= lo || hi-lo > 25*3600 {
		w.WriteHeader(400)
		return
	}
	hi = min(hi, now)
	kind := r.PathValue("kind")
	if limit, ok := map[string]int64{"clip": 60, "play": 600, "thumb": 3}[kind]; ok {
		if hi-lo > limit || (kind != "clip" && r.URL.Query().Has("download")) {
			w.WriteHeader(400)
			return
		}
		a.clip(w, r, n, lo, hi)
		return
	}
	if r.PathValue("kind") != "day" {
		w.WriteHeader(404)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	select {
	case a.searches <- struct{}{}:
		defer func() { <-a.searches }()
	case <-ctx.Done():
		w.WriteHeader(503)
		return
	}
	rows, err := a.records(ctx, n, lo, hi, false, 0)
	if err != nil {
		w.WriteHeader(502)
		return
	}
	people, err := a.records(ctx, n, lo, hi, true, 0)
	result := buildTimeline(rows, people)
	result.PeopleUnavailable = err != nil
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(result)
}

// Bound parallel replay to the largest supported group. A foreground seek preempts a thumbnail.
func (a *archive) reserve(ctx context.Context, thumb context.CancelFunc) bool {
	a.mu.Lock()
	if thumb != nil {
		defer a.mu.Unlock()
		if a.waiting > 0 || len(a.slots) > 0 {
			return false
		}
		select {
		case a.slots <- struct{}{}:
			a.cancelThumb = thumb
			return true
		default:
			return false
		}
	}
	a.waiting++
	if a.cancelThumb != nil {
		a.cancelThumb()
	}
	a.mu.Unlock()
	defer func() { a.mu.Lock(); a.waiting--; a.mu.Unlock() }()
	select {
	case a.slots <- struct{}{}:
		return true
	case <-time.After(2 * time.Second):
		return false
	case <-ctx.Done():
		return false
	}
}
func (a *archive) release(thumb bool) {
	a.mu.Lock()
	if thumb {
		a.cancelThumb = nil
	}
	<-a.slots
	a.mu.Unlock()
}

var replayInput func(context.Context, Config, int, int64, int64, *atomic.Int64) io.ReadCloser

func (a *archive) clip(w http.ResponseWriter, r *http.Request, n int, lo, hi int64) {
	thumb := r.PathValue("kind") == "thumb"
	timeout := time.Duration(hi-lo+25) * time.Second
	if thumb {
		timeout = 8 * time.Second
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	var preempt context.CancelFunc
	if thumb {
		preempt = cancel
	}
	if !a.reserve(ctx, preempt) {
		w.WriteHeader(429)
		return
	}
	defer a.release(thumb)
	uri := fmt.Sprintf("rtsp://%s@%s:554/c%d/b%d/e%d/replay/s0/", url.UserPassword(a.cfg.Username, a.cfg.Password), a.cfg.Host, n, lo, min(hi+6, time.Now().Unix()))
	args := strings.Fields("-nostdin -loglevel error -f concat -safe 0 -protocol_whitelist pipe,tcp,udp,rtp,rtsp -analyzeduration 200000 -probesize 128000 -i pipe:0 -map 0:v:0 -an")
	var actual atomic.Int64
	var input io.Reader = strings.NewReader("ffconcat version 1.0\nfile '" + uri + "'\noption rtsp_transport tcp\noption timeout 7000000\n")
	if replayInput != nil && r.PathValue("kind") == "play" {
		source := replayInput(ctx, a.cfg, n, lo, min(hi+6, time.Now().Unix()), &actual)
		defer source.Close()
		input = source
		args = strings.Fields("-nostdin -loglevel error -f matroska -protocol_whitelist pipe -analyzeduration 200000 -probesize 128000 -i pipe:0 -map 0:v:0 -an")
	}
	if thumb {
		args = append(args, strings.Fields("-frames:v 1 -vf scale=192:-2 -threads 1 -q:v 5 -c:v mjpeg -f image2pipe pipe:1")...)
	} else {
		args = append(args, "-t", strconv.FormatInt(hi-lo, 10))
		width := 1280
		if r.PathValue("kind") == "play" && r.URL.Query().Get("preview") == "1" {
			width = 640
		}
		args = append(args, "-vf", fmt.Sprintf("scale=%d:-2", width))
		args = append(args, strings.Fields(" -c:v libx264 -threads 2 -preset ultrafast -tune zerolatency -pix_fmt yuv420p -g 15 -bf 0 -maxrate 2200k -bufsize 2200k -movflags +empty_moov+default_base_moof+frag_keyframe -frag_duration 250000 -flush_packets 1 -f mp4 pipe:1")...)

	}
	cmd := exec.CommandContext(ctx, "ffmpeg", args...)
	cmd.Stdin = input
	if thumb {
		data, err := cmd.Output()
		if err != nil || len(data) == 0 {
			w.WriteHeader(502)
			return
		}
		w.Header().Set("Content-Type", "image/jpeg")
		w.Write(data)
		return
	}
	pipe, err := cmd.StdoutPipe()
	if err != nil || cmd.Start() != nil {
		w.WriteHeader(502)
		return
	}
	defer cmd.Wait()
	defer cancel()
	buf := make([]byte, 32768)
	count, err := pipe.Read(buf)
	if err != nil || count == 0 {
		w.WriteHeader(502)
		return
	}
	http.NewResponseController(w).SetWriteDeadline(time.Now().Add(timeout))
	if sec := actual.Load(); sec >= lo && sec < hi {
		w.Header().Set("X-Patio-Start", strconv.FormatInt(sec, 10))
	}
	w.Header().Set("Content-Type", "video/mp4")
	w.Header().Set("Accept-Ranges", "none")
	if r.URL.Query().Get("download") == "1" {
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=patio-%d-%d.mp4", n, lo))
	}
	if _, err = w.Write(buf[:count]); err != nil {
		return
	}
	http.NewResponseController(w).Flush()
	io.Copy(w, pipe)
}
