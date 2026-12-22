//go:build native && cgo

package main

import (
	"strings"
	"testing"
)

func TestNativePipeline(t *testing.T) {
	for _, hd := range []bool{true, false} {
		p := pipeline(hd, true)
		if strings.Contains(p, "vah") || !strings.Contains(p, "rtph264depay") {
			t.Fatal(p)
		}
		p = pipeline(hd, false)
		if !strings.Contains(p, "memory:VAMemory") || !strings.Contains(p, "b-frames=0") || strings.Contains(p, "rtsp://") {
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
	if sampleDuration(10, 100000010, 15) != 100000000 {
		t.Fatal("expected 10 fps")
	}
	for _, v := range [][2]uint64{{5, 4}, {0, 0}, {0, 900000000}, {^uint64(0), 50000000}} {
		if sampleDuration(v[0], v[1], 15) != 66666666 {
			t.Fatal("bad fallback")
		}
	}
}
