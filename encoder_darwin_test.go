package main

import "testing"

func TestHardwareEncoderVideoToolbox(t *testing.T) {
	input, output, err := hardwareEncoder("videotoolbox")
	if err != nil {
		t.Fatal(err)
	}
	if input != "-hwaccel none -c:v hevc -threads:v 2 -thread_type:v slice" {
		t.Errorf("before input flags = %q", input)
	}
	if output != "-c:v h264_videotoolbox -realtime 1 -allow_sw 0 -prio_speed 1 -pix_fmt yuv420p" {
		t.Errorf("after input flags = %q", output)
	}
}

func TestHardwareEncoderRequiresExplicitMode(t *testing.T) {
	for _, mode := range []string{"", "cpu", "auto", "vaapi", "VideoToolbox", " videotoolbox", "videotoolbox ", "videotoolbox -allow_sw 1"} {
		input, output, err := hardwareEncoder(mode)
		if err == nil || input != "" || output != "" {
			t.Errorf("mode %q returned (%q, %q, %v), want empty flags and an error", mode, input, output, err)
		}
	}
}
