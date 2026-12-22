//go:build native && cgo

package main

/*
#cgo pkg-config: gstreamer-app-1.0 gstreamer-video-1.0 gstreamer-rtp-1.0
#include <gst/app/gstappsink.h>
#include <gst/video/video-event.h>
#include <gst/rtp/gstrtpbuffer.h>
#include <stdlib.h>

// This recorder puts Unix seconds in its 0xABAC extension. Some other
// devices use NTP seconds. Only accept a value near the requested clip.
static GstPadProbeReturn replay_stamp(GstPad *pad, GstPadProbeInfo *info, gpointer opaque) {
 GstRTPBuffer packet = GST_RTP_BUFFER_INIT;
 GstBuffer *b=GST_PAD_PROBE_INFO_BUFFER(info);
 if (!b || !gst_rtp_buffer_map(b,GST_MAP_READ,&packet)) return GST_PAD_PROBE_OK;
 guint16 id; gpointer data; guint words;
 guint32 stamp=0;
 if (gst_rtp_buffer_get_extension_data(&packet,&id,&data,&words) && id==0xabac && words>=2)
   stamp=GST_READ_UINT32_BE(data);
 gst_rtp_buffer_unmap(&packet);
 if (!stamp) return GST_PAD_PROBE_OK;
 g_atomic_int_set((gint*)opaque,(gint)stamp);
 return GST_PAD_PROBE_REMOVE;
}
static void measure_start(GstElement *p,gint *stamp) {
 GstElement *d=gst_bin_get_by_name(GST_BIN(p),"depay");
 GstPad *pad=gst_element_get_static_pad(d,"sink");
 gst_pad_add_probe(pad,GST_PAD_PROBE_TYPE_BUFFER,replay_stamp,stamp,NULL);
 gst_object_unref(pad);
 gst_object_unref(d);
}


// Only address our local encoder. Never forward keyframe requests to a camera.
static void request_keyframe(GstElement *pipeline) {
 GstElement *encoder = gst_bin_get_by_name(GST_BIN(pipeline), "localencoder");
 if(!encoder) return;
 GstPad *pad = gst_element_get_static_pad(encoder, "sink");
 if(pad) {
   gst_pad_send_event(pad, gst_video_event_new_downstream_force_key_unit(
     GST_CLOCK_TIME_NONE, GST_CLOCK_TIME_NONE, GST_CLOCK_TIME_NONE, TRUE, 0));
   gst_object_unref(pad);
 }
 gst_object_unref(encoder);
}

static GstElement *start_pipeline(char *description, char *location, char *user, char *password, gint *stamp) {
 GError *error = NULL;
 GstElement *p = gst_parse_launch(description, &error);
 if(error || !p) {
   if(error) g_error_free(error);
   if(p) gst_object_unref(p);
   return NULL;
 }
 if(stamp) measure_start(p,stamp);
 GstElement *src = gst_bin_get_by_name(GST_BIN(p),"camera");
 g_object_set(src,"location",location,"user-id",user,"user-pw",password,NULL);
 gst_object_unref(src);
 if(gst_element_set_state(p,GST_STATE_PLAYING)==GST_STATE_CHANGE_FAILURE) {
   gst_element_set_state(p,GST_STATE_NULL);
   gst_object_unref(p);
   return NULL;
 }
 return p;
}
static void finish(GstElement *p, GstElement *sink) {
 gst_element_set_state(p,GST_STATE_NULL);
 gst_object_unref(sink);
 gst_object_unref(p);
}
static gsize pull(GstElement *sink, void *data, gsize size, guint64 *pts) {
 GstSample *sample=gst_app_sink_try_pull_sample(GST_APP_SINK(sink),250*GST_MSECOND);
 if(!sample) return 0;
 GstBuffer *b=gst_sample_get_buffer(sample);
 *pts=GST_BUFFER_PTS(b);
 gsize n=gst_buffer_get_size(b);
 if(n<=size) n=gst_buffer_extract(b,0,data,n);
 gst_sample_unref(sample);
 return n;
}
static gint get_start(gint *stamp) {return g_atomic_int_get(stamp);}
static gint read_chunk(GstElement *sink,void *dst,gsize size) {
 GstSample *sample=gst_app_sink_try_pull_sample(GST_APP_SINK(sink),200*GST_MSECOND);
 if(!sample) return gst_app_sink_is_eos(GST_APP_SINK(sink)) ? -1:0;
 GstBuffer *b=gst_sample_get_buffer(sample);
 gsize n=gst_buffer_get_size(b);
 gint result=n>size?-1:(gint)gst_buffer_extract(b,0,dst,n);
 gst_sample_unref(sample);
 return result;
}
*/
import "C"

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	"github.com/pion/interceptor"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

func init() { nativeServe = runNative }

type feed struct {
	track  *webrtc.TrackLocalStaticSample
	cancel context.CancelFunc
	refs   int
	join   atomic.Bool
}
type engine struct {
	cfg         Config
	api         *webrtc.API
	mu          sync.Mutex
	feeds       map[string]*feed
	passthrough map[string]bool
	peers       chan struct{}
}

func pipeline(hd, copyOnly bool) string {
	const src = "rtspsrc name=camera protocols=tcp latency=80 buffer-mode=none tcp-timeout=5000000 ! application/x-rtp,media=video,encoding-name="
	const sink = " ! h264parse config-interval=-1 ! video/x-h264,stream-format=byte-stream,alignment=au ! appsink name=out sync=true max-buffers=4 drop=false"
	if copyOnly {
		return src + "H264 ! rtph264depay" + sink
	}
	rate := 600
	if hd {
		rate = 4000
	}
	if os.Getenv("PATIO_NATIVE_SOFTWARE") == "1" {
		return src + "H265 ! rtph265depay ! h265parse ! avdec_h265 max-threads=2 ! videoconvert ! video/x-raw,format=I420 ! " + fmt.Sprintf("x264enc name=localencoder threads=2 tune=zerolatency speed-preset=ultrafast bframes=0 key-int-max=15 bitrate=%d ! video/x-h264,profile=constrained-baseline", rate) + sink
	}
	return src + "H265 ! rtph265depay ! h265parse ! vah265dec ! video/x-raw(memory:VAMemory),format=NV12 ! " + fmt.Sprintf("vah264enc name=localencoder b-frames=0 key-int-max=15 bitrate=%d ! video/x-h264,profile=constrained-baseline", rate) + sink
}

// WriteSample advances the *next* RTP timestamp. A single late camera
// frame must not stretch the following frame. Estimate cadence from the
// central three of five PTS deltas, keeping genuine rate changes.
type cadence struct {
	previous uint64
	window   [5]time.Duration
	cursor   int
}

func newCadence(fps int) cadence {
	c := cadence{previous: ^uint64(0)}
	for i := range c.window {
		c.window[i] = time.Second / time.Duration(fps)
	}
	return c
}
func (c *cadence) step(pts uint64) time.Duration {
	prev := c.previous
	c.previous = pts
	if pts > prev && pts-prev >= uint64(time.Second/120) && pts-prev <= uint64(time.Second/2) {
		c.window[c.cursor] = time.Duration(pts - prev)
		c.cursor = (c.cursor + 1) % len(c.window)
	}
	sorted := c.window
	slices.Sort(sorted[:])
	d := (sorted[1] + sorted[2] + sorted[3]) / 3
	if sorted[3]-sorted[1] > sorted[2]/8 {
		d = sorted[2]
	}
	// Restore whole-frame rates from millisecond-quantized camera clocks.
	period := time.Second / ((time.Second + d/2) / d)
	if (d - period).Abs() <= period/50 {
		return period
	}
	return d
}

func (e *engine) pump(ctx context.Context, id string, f *feed) {
	hd := strings.HasSuffix(id, "hd")
	stream := 1
	if hd {
		stream = 0
	}
	uri := fmt.Sprintf("rtsp://%s:554/unicast/c%s/s%d/live", e.cfg.Host, id[:len(id)-2], stream)

	desc, loc, user, pass, name := C.CString(pipeline(hd, e.passthrough[id])), C.CString(uri), C.CString(e.cfg.Username), C.CString(e.cfg.Password), C.CString("out")
	for _, p := range []*C.char{desc, loc, user, pass, name} {
		defer C.free(unsafe.Pointer(p))
	}
	fps := e.cfg.FrameRate
	if fps == 0 {
		fps = 15
	}
	data := make([]byte, 2<<20)
	for ctx.Err() == nil {
		p := C.start_pipeline(desc, loc, user, pass, nil)
		if p == nil {
			return
		}
		sink := C.gst_bin_get_by_name((*C.GstBin)(unsafe.Pointer(p)), name)
		clock := newCadence(fps)
		var pts C.guint64
		last := time.Now()
		var forced time.Time
		for ctx.Err() == nil && time.Since(last) < 6*time.Second {
			n := int(C.pull(sink, unsafe.Pointer(&data[0]), C.gsize(len(data)), &pts))
			if n == 0 || n > len(data) {
				continue
			}
			last = time.Now()
			if !e.passthrough[id] && last.Sub(forced) >= 400*time.Millisecond && f.join.Swap(false) {
				C.request_keyframe(p)
				forced = last
			}
			period := clock.step(uint64(pts))
			f.track.WriteSample(media.Sample{Data: data[:n], Duration: period})
		}
		C.finish(p, sink)
	}
}

var codec = webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeH264, ClockRate: 90000, SDPFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f"}

func (e *engine) acquire(id string) (*feed, func()) {
	e.mu.Lock()
	defer e.mu.Unlock()
	f := e.feeds[id]
	if f == nil {
		ctx, cancel := context.WithCancel(context.Background())
		track, _ := webrtc.NewTrackLocalStaticSample(codec, "video", id)
		f = &feed{track: track, cancel: cancel}
		e.feeds[id] = f
		go e.pump(ctx, id, f)
	}
	f.refs++
	return f, func() {
		e.mu.Lock()
		defer e.mu.Unlock()
		f.refs--
		if f.refs == 0 {
			delete(e.feeds, id)
			f.cancel()
		}
	}
}
func (e *engine) offer(w http.ResponseWriter, r *http.Request, id string, sdp []byte) {
	select {
	case e.peers <- struct{}{}:
	default:
		w.WriteHeader(429)
		return
	}
	pc, err := e.api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		<-e.peers
		w.WriteHeader(503)
		return
	}
	f, release := e.acquire(id)
	closePeer := sync.OnceFunc(func() { pc.Close(); release(); <-e.peers })
	connected := make(chan struct{})
	ready := sync.OnceFunc(func() { close(connected) })
	pc.OnConnectionStateChange(func(s webrtc.PeerConnectionState) {
		switch s {
		case webrtc.PeerConnectionStateConnected:
			f.join.Store(true)
			ready()
		case webrtc.PeerConnectionStateFailed, webrtc.PeerConnectionStateDisconnected, webrtc.PeerConnectionStateClosed:
			go closePeer()
		}
	})
	ok := false
	defer func() {
		if !ok {
			closePeer()
			w.WriteHeader(502)
		}
	}()
	sender, err := pc.AddTrack(f.track)
	if err != nil {
		return
	}
	go func() {
		for {
			if _, _, err := sender.ReadRTCP(); err != nil {
				return
			}
		}
	}()
	if pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: string(sdp)}) != nil {
		return
	}
	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		return
	}
	done := webrtc.GatheringCompletePromise(pc)
	if pc.SetLocalDescription(answer) != nil {
		return
	}
	select {
	case <-done:
	case <-time.After(4 * time.Second):
		return
	case <-r.Context().Done():
		return
	}
	w.Header().Set("Content-Type", "application/sdp")
	_, err = w.Write([]byte(pc.LocalDescription().SDP))
	ok = err == nil
	go func() {
		select {
		case <-connected:
		case <-time.After(15 * time.Second):
			closePeer()
		}
	}()
}

const playoutURI = "http://www.webrtc.org/experiments/rtp-hdrext/playout-delay"

// Negotiate a 0–100 ms playout window (10 ms units) per peer.
// The same encoded track can serve browsers with different extension IDs.
type playout struct{ interceptor.NoOp }

func (playout) NewInterceptor(string) (interceptor.Interceptor, error) { return &playout{}, nil }
func (*playout) BindLocalStream(info *interceptor.StreamInfo, w interceptor.RTPWriter) interceptor.RTPWriter {
	for _, ext := range info.RTPHeaderExtensions {
		if ext.URI != playoutURI || ext.ID < 1 || ext.ID > 255 {
			continue
		}
		delay, _ := (&rtp.PlayoutDelayExtension{MinDelay: 0, MaxDelay: 10}).Marshal()
		return interceptor.RTPWriterFunc(func(h *rtp.Header, b []byte, a interceptor.Attributes) (int, error) {
			out := h.Clone()
			if err := out.SetExtension(uint8(ext.ID), delay); err != nil {
				return w.Write(h, b, a)
			}
			return w.Write(&out, b, a)
		})
	}
	return w
}

func runNative(addr string, tls bool, key string, c Config) error {
	if tls {
		return fmt.Errorf("native pilot requires loopback")
	}
	C.gst_init(nil, nil)
	if os.Getenv("PATIO_REPLAY_CLOCK") == "1" {
		replayInput = timedInput
	}
	var m webrtc.MediaEngine
	if err := m.RegisterCodec(webrtc.RTPCodecParameters{RTPCodecCapability: codec, PayloadType: 102}, webrtc.RTPCodecTypeVideo); err != nil {
		return err
	}
	if err := m.RegisterHeaderExtension(webrtc.RTPHeaderExtensionCapability{URI: playoutURI}, webrtc.RTPCodecTypeVideo); err != nil {
		return err
	}
	var registry interceptor.Registry
	if err := webrtc.RegisterDefaultInterceptors(&m, &registry); err != nil {
		return err
	}
	registry.Add(playout{})
	var settings webrtc.SettingEngine
	settings.SetIncludeLoopbackCandidate(true)
	settings.SetInterfaceFilter(func(name string) bool { return name == "lo" })
	e := &engine{cfg: c, api: webrtc.NewAPI(webrtc.WithInterceptorRegistry(&registry), webrtc.WithMediaEngine(&m), webrtc.WithSettingEngine(settings)), feeds: map[string]*feed{}, passthrough: map[string]bool{}, peers: make(chan struct{}, 24)}
	for _, id := range strings.Split(os.Getenv("PATIO_H264"), ",") {
		if id == "" {
			continue
		}
		if !allows(c.Cameras, id) {
			return fmt.Errorf("unknown H264 source")
		}
		e.passthrough[id] = true
	}
	srv := http.Server{Addr: addr, Handler: withOffer(key, false, c, e.offer), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 20 * time.Second}
	return srv.ListenAndServe()
}

// Keep one recorder connection. Remux the compressed video with its original
// cadence and hand it to the same software converter used by the archive.
func timedInput(ctx context.Context, c Config, n int, lo, hi int64, stamp *atomic.Int64) io.ReadCloser {
	r, w := io.Pipe()
	go func() {
		defer w.Close()
		const desc = "rtspsrc name=camera protocols=tcp latency=80 tcp-timeout=5000000 ! application/x-rtp,media=video,encoding-name=H265 ! rtph265depay name=depay ! h265parse ! matroskamux streamable=true ! appsink name=out sync=false max-buffers=16"
		uri := fmt.Sprintf("rtsp://%s:554/c%d/b%d/e%d/replay/s0/", c.Host, n, lo, hi)
		d, loc, user, pass, name := C.CString(desc), C.CString(uri), C.CString(c.Username), C.CString(c.Password), C.CString("out")
		for _, s := range []*C.char{d, loc, user, pass, name} {
			defer C.free(unsafe.Pointer(s))
		}
		epoch := (*C.gint)(C.calloc(1, 4))
		defer C.free(unsafe.Pointer(epoch))
		p := C.start_pipeline(d, loc, user, pass, epoch)
		if p == nil {
			return
		}
		sink := C.gst_bin_get_by_name((*C.GstBin)(unsafe.Pointer(p)), name)
		defer C.finish(p, sink)
		buf := make([]byte, 2<<20)
		last := time.Now()
		for ctx.Err() == nil && time.Since(last) < 8*time.Second {
			size := int(C.read_chunk(sink, unsafe.Pointer(&buf[0]), C.gsize(len(buf))))
			if size < 0 {
				return
			}
			if size == 0 {
				continue
			}
			last = time.Now()
			if sec := int64(uint32(C.get_start(epoch))); sec >= lo && sec < hi && sec-lo <= 8 {
				stamp.Store(sec)
			}
			if _, err := w.Write(buf[:size]); err != nil {
				return
			}
		}
	}()
	return r
}
