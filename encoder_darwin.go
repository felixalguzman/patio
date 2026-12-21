package main

import "errors"

func hardwareEncoder(mode string) (input string, output string, err error) {
	if mode != "videotoolbox" {
		return "", "", errors.New("unsupported Darwin encoder mode")
	}

	// Slice threading avoids buffering extra frames for parallel HEVC decode.
	const decode = "-hwaccel none -c:v hevc -threads:v 2 -thread_type:v slice"
	const encode = "-c:v h264_videotoolbox -realtime 1 -allow_sw 0 -prio_speed 1 -pix_fmt yuv420p"
	return decode, encode, nil
}
