//go:build native && cgo

package main

import (
	"strings"
	"testing"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/rtp"
)

func TestNativePipeline(t *testing.T) {
	t.Setenv("PATIO_NATIVE_SOFTWARE", "")
	for _, hd := range []bool{true, false} {
		p := pipeline(hd, true)
		if strings.Contains(p, "localencoder") || strings.Contains(p, "vah") || !strings.Contains(p, "rtph264depay") {
			t.Fatal(p)
		}
		p = pipeline(hd, false)
		if !strings.Contains(p, "vah264enc name=localencoder") || !strings.Contains(p, "memory:VAMemory") || !strings.Contains(p, "b-frames=0") || strings.Contains(p, "rtsp://") {
			t.Fatal(p)
		}
		if strings.Contains(p, "bitrate=4000") != hd {
			t.Fatal(p)
		}
	}
}
func TestNativeSharedFeed(t *testing.T) {
	// Seed an existing stream. No camera or GPU required.
	stopped := false
	f := &feed{cancel: func() { stopped = true }}
	e := engine{feeds: map[string]*feed{"1sd": f}}
	first, leave1 := e.acquire("1sd")
	second, leave2 := e.acquire("1sd")
	if first != second || f.refs != 2 {
		t.Fatal("duplicated stream")
	}
	leave1()
	if stopped || f.refs != 1 {
		t.Fatal("stopped while watching")
	}
	leave2()
	if !stopped || len(e.feeds) != 0 {
		t.Fatal("stream left running")
	}
}
func TestNativeLoopbackOnly(t *testing.T) {
	if runNative("", true, "", Config{}) == nil {
		t.Fatal("accepted LAN listener")
	}
}

func TestVariableRate(t *testing.T) {
	clock := newCadence(15)
	// A delayed burst seen on a 15 fps feed, followed by a real rate change.
	for _, ms := range []uint64{0, 66, 133, 200, 429, 493, 560, 627, 694, 760, 827} {
		if d := clock.step(ms * 1000000); d != time.Second/15 {
			t.Fatalf("spike at %d stretched period to %s", ms, d)
		}
	}
	for _, ms := range []uint64{927, 1027, 1127, 1227, 1327} {
		clock.step(ms * 1000000)
	}
	for _, ms := range []uint64{1427, 1427, 1227, 3000} {
		if d := clock.step(ms * 1000000); d != 100*time.Millisecond {
			t.Fatalf("expected 10 fps, got %s", d)
		}
	}
}

func TestNegotiatedPlayout(t *testing.T) {
	for _, id := range []int{0, 7} {
		in := rtp.Header{Version: 2, Timestamp: 99}
		info := interceptor.StreamInfo{}
		if id != 0 {
			info.RTPHeaderExtensions = []interceptor.RTPHeaderExtension{{ID: id, URI: playoutURI}}
		}
		called := false
		writer := (&playout{}).BindLocalStream(&info, interceptor.RTPWriterFunc(func(out *rtp.Header, _ []byte, _ interceptor.Attributes) (int, error) {
			called = true
			if out.Timestamp != in.Timestamp || out.Extension != (id != 0) {
				t.Fatal("incorrect RTP header")
			}
			if id != 0 {
				var delay rtp.PlayoutDelayExtension
				if delay.Unmarshal(out.GetExtension(uint8(id))) != nil || delay.MinDelay != 0 || delay.MaxDelay != 10 {
					t.Fatal("incorrect playout window")
				}
			}
			return 0, nil
		}))
		if _, err := writer.Write(&in, nil, nil); err != nil || !called || in.Extension {
			t.Fatal("shared header modified or packet lost")
		}
	}
}

func TestSoftwarePipeline(t *testing.T) {
	t.Setenv("PATIO_NATIVE_SOFTWARE", "1")
	desc := pipeline(false, false)
	if strings.Contains(desc, "vah") || !strings.Contains(desc, "x264enc name=localencoder") || !strings.Contains(desc, "avdec_h265") || strings.Contains(pipeline(false, true), "x264enc") {
		t.Fatal(desc)
	}
}
