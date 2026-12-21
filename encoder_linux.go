package main

import "errors"

// hardwareEncoder splits FFmpeg options around the concat input. Both paths
// pass hardware frames to the encoder, so omit the CPU path's -pix_fmt.
func hardwareEncoder(mode string) (input string, output string, err error) {
	const device = "/dev/dri/renderD128"
	switch mode {
	case "qsv":
		// Derive Quick Sync from the selected Linux render node. Set the
		// decoder and encoder queue depths independently on either side of -i.
		return "-init_hw_device vaapi=va:" + device + " -init_hw_device qsv=qs@va -hwaccel qsv -hwaccel_device qs -hwaccel_output_format qsv -c:v hevc_qsv -async_depth 1",
			"-c:v h264_qsv -preset veryfast -async_depth 1 -look_ahead 0 -bsf:v filter_units=remove_types=6", nil
	case "vaapi":
		// Let FFmpeg select the source codec. Keep format conversion on the GPU.
		return "-hwaccel vaapi -hwaccel_device " + device + " -hwaccel_output_format vaapi -threads:v 1",
			"-vf scale_vaapi=format=nv12 -c:v h264_vaapi -async_depth 1", nil
	default:
		return "", "", errors.New("unsupported hardware encoder")
	}
}
