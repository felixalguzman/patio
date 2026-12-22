//go:build native && cgo

package main

/*
#cgo pkg-config: gstreamer-app-1.0
#include <gst/app/gstappsink.h>
#include <stdlib.h>

static GstElement *start_pipeline(char *description, char *location, char *user, char *password) {
 GError *error = NULL;
 GstElement *p = gst_parse_launch(description, &error);
 if(error || !p) {
   if(error) g_error_free(error);
   if(p) gst_object_unref(p);
   return NULL;
 }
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
*/
import "C"

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
	"unsafe"

	"github.com/pion/webrtc/v4"
	"github.com/pion/webrtc/v4/pkg/media"
)

func init() { nativeServe = runNative }

type feed struct {
	track  *webrtc.TrackLocalStaticSample
	cancel context.CancelFunc
	refs   int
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
	const src = "rtspsrc name=camera protocols=tcp latency=60 tcp-timeout=5000000 ! application/x-rtp,media=video,encoding-name="
	const sink = " ! h264parse config-interval=-1 ! video/x-h264,stream-format=byte-stream,alignment=au ! appsink name=out sync=false max-buffers=4 drop=true"
	if copyOnly {
		return src + "H264 ! rtph264depay" + sink
	}
	rate := 600
	if hd {
		rate = 4000
	}
	return src + "H265 ! rtph265depay ! h265parse ! vah265dec ! video/x-raw(memory:VAMemory),format=NV12 ! " + fmt.Sprintf("vah264enc b-frames=0 key-int-max=15 bitrate=%d ! video/x-h264,profile=constrained-baseline", rate) + sink
}

// Cameras can advertise 15 fps while sending fewer frames at night.
// Use the last observed interval, with a fallback at startup and discontinuities.
func sampleDuration(previous, current uint64, fps int) time.Duration {
	if current > previous && current-previous >= uint64(time.Second/120) && current-previous <= uint64(time.Second/2) {
		return time.Duration(current - previous)
	}
	return time.Second / time.Duration(fps)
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
		p := C.start_pipeline(desc, loc, user, pass)
		if p == nil {
			return
		}
		sink := C.gst_bin_get_by_name((*C.GstBin)(unsafe.Pointer(p)), name)
		previous := ^uint64(0)
		var pts C.guint64
		last := time.Now()
		for ctx.Err() == nil && time.Since(last) < 6*time.Second {
			n := int(C.pull(sink, unsafe.Pointer(&data[0]), C.gsize(len(data)), &pts))
			if n == 0 || n > len(data) {
				continue
			}
			last = time.Now()
			f.track.WriteSample(media.Sample{Data: data[:n], Duration: sampleDuration(previous, uint64(pts), fps)})
			previous = uint64(pts)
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
func runNative(addr string, tls bool, key string, c Config) error {
	if tls {
		return fmt.Errorf("native pilot requires loopback")
	}
	C.gst_init(nil, nil)
	var m webrtc.MediaEngine
	if err := m.RegisterCodec(webrtc.RTPCodecParameters{RTPCodecCapability: codec, PayloadType: 102}, webrtc.RTPCodecTypeVideo); err != nil {
		return err
	}
	var settings webrtc.SettingEngine
	settings.SetIncludeLoopbackCandidate(true)
	settings.SetInterfaceFilter(func(name string) bool { return name == "lo" })
	e := &engine{cfg: c, api: webrtc.NewAPI(webrtc.WithMediaEngine(&m), webrtc.WithSettingEngine(settings)), feeds: map[string]*feed{}, passthrough: map[string]bool{}, peers: make(chan struct{}, 24)}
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
