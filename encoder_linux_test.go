package main

import (
	"strings"
	"testing"
)

func TestHardwareEncoder(t *testing.T) {
	for _, mode := range []string{"qsv", "vaapi"} {
		t.Run(mode, func(t *testing.T) {
			input, output, err := hardwareEncoder(mode)
			if err != nil {
				t.Fatal(err)
			}
			check := func(flags string, required ...string) {
				t.Helper()
				fields := strings.Fields(flags)
				if strings.Join(fields, " ") != flags {
					t.Errorf("unexpected spacing in %q", flags)
				}
				for _, field := range fields {
					switch field {
					case "-map", "-an", "-b:v", "-bf", "-g", "-f", "-i", "-pix_fmt":
						t.Errorf("caller owns %s", field)
					}
				}
				for _, want := range required {
					if !strings.Contains(" "+flags+" ", " "+want+" ") {
						t.Errorf("missing %q in %q", want, flags)
					}
				}
			}
			check(input, "-hwaccel "+mode, "-hwaccel_output_format "+mode)
			check(output, "-c:v h264_"+mode, "-async_depth 1")
			if mode == "qsv" {
				check(input, "-init_hw_device vaapi=va:/dev/dri/renderD128", "-init_hw_device qsv=qs@va", "-hwaccel_device qs", "-c:v hevc_qsv", "-async_depth 1")
				check(output, "-preset veryfast", "-look_ahead 0", "-bsf:v filter_units=remove_types=6")
			} else {
				check(input, "-hwaccel_device /dev/dri/renderD128")
				check(output, "-vf scale_vaapi=format=nv12")
			}
		})
	}
}

func TestHardwareEncoderRejectsUnknownMode(t *testing.T) {
	for _, mode := range []string{"", "auto", "cpu", "QSV", "vaapi -an"} {
		input, output, err := hardwareEncoder(mode)
		if err == nil || input != "" || output != "" {
			t.Errorf("expected error and empty flags for %q", mode)
		}
	}
}
