# Native live video experiment

This Linux-only build keeps Patio's Go routing, authentication, archive and browser UI. Live video runs in the same process. GStreamer's C API opens each requested RTSP stream over TCP, decodes HEVC and encodes constrained-baseline H.264 through VA-API. The decoder and encoder negotiate NV12 GPU surfaces. Each compressed access unit is copied into a reusable Go buffer and passed to a shared Pion WebRTC track. Each viewer still has a separate encrypted WebRTC session.

Only a loopback listener and loopback ICE candidates are enabled. Keep the normal relay build for network viewers. Live video in this mode doesn't start go2rtc or FFmpeg. Recorded video and thumbnails still use FFmpeg. The pilot supports on-demand streams only. The normal encoder and preload environment settings apply only to the relay engine.

## Run

Use the same private configuration as the normal build. Install a C compiler, pkg-config, Go, GStreamer development files including gstreamer-app-1.0, RTSP, RTP, codec parser and VA plugins, and a compatible VA driver. Check the plugins on the host.

```sh
for plugin in rtspsrc rtph265depay rtph264depay h265parse h264parse vah265dec vah264enc appsink; do
  gst-inspect-1.0 "$plugin" >/dev/null || exit 1
done
go test -race -tags native ./...
go build -tags native -o dist/patio-native .
cd private
PATIO_ENGINE=native PATIO_ADDR=127.0.0.1:8955 ../dist/patio-native
```

Open http://127.0.0.1:8955 locally. To stop, press Ctrl-C. A simultaneous normal pilot can remain on 8944. Avoid opening both grids concurrently during benchmarks.

For a source already sending WebRTC-compatible H.264 without B frames, set a comma-separated allowlist such as `PATIO_H264=1sd,3hd`. That path depayloads and parses H.264 directly. It has not been tested with real H.264 cameras here. An incorrect selection or unavailable VA support can leave the tile without video. This experiment doesn't write to the recorder or automatically fall back to software. Avoid enabling GStreamer debug logging on private feeds.

## Compare

From the repository with Chrome, Playwright and psutil installed, run `python compare.py 8944:PID1 8955:PID2` after substituting each trusted local server PID. The benchmark uses private/key, opens all configured previews in a fresh browser context for each server, waits two seconds and samples 40 times at roughly half-second intervals. CPU is expressed as a percentage of one logical core. PSS covers the server process tree and excludes Chrome. GPU and power readings are optional driver samples from card1 and can include unrelated workloads. The browser jitter buffer measurement excludes camera capture, processing, transport and display time.

### Pilot observations

One sequential run on Linux with a Radeon 760M, six HEVC 640×360 sources and Chrome on the same host. Each row covers about 21 seconds after warmup. The hardware FFmpeg comparison used temporary relay ports. Startup measures login to all tiles playing without preloading. Drops are browser presentation drops across the grid.

| Path | Startup | CPU (% of one core) | PSS | Jitter buffer | Drops | WebRTC freezes | Package sensor |
|---|---:|---:|---:|---:|---:|---:|---:|
| Native VA + Pion | 935 ms | 8.6% | 68 MiB | 120 ms | 18 | 0 | 11.0 W |
| FFmpeg VA + relay | 913 ms | 9.6% | 243 MiB | 121 ms | 2 | 1 | 11.3 W |
| FFmpeg CPU + relay | 915 ms | 26.9% | 304 MiB | 156 ms | 2 | 0 | 9.8 W |

One preview supplied about ten frames per second despite advertising fifteen. Native preserved that cadence. The CPU relay requests a constant fifteen fps, which can duplicate frames. All three runs reported zero WebRTC packet loss. Opening two independent browser contexts on native held the recorder connection count at six. After closing one context all six feeds advanced in the other. Closing both released all six connections.

Native showed a substantial memory advantage. Startup differences were small and presentation drops need more work. These short runs don't establish sustained power, picture quality, scene-to-screen delay, performance on Intel hardware or behavior under concurrent media transcoding.
