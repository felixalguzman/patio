# Native live video experiment

This Linux-only build keeps Patio's Go routing, authentication, archive and browser UI. Live video runs in the same process. GStreamer's C API opens each requested RTSP stream over TCP, decodes HEVC and encodes constrained-baseline H.264 through VA-API. The decoder and encoder negotiate NV12 GPU surfaces. Each compressed access unit is copied into a reusable Go buffer and passed to a shared Pion WebRTC track. Each viewer still has a separate encrypted WebRTC session.

Only a loopback listener and loopback ICE candidates are enabled. Keep the normal relay build for network viewers. Live video in this mode doesn't start go2rtc or FFmpeg. Recorded video and thumbnails still use FFmpeg. The pilot supports on-demand streams only. The normal encoder and preload environment settings apply only to the relay engine.

## Run

Use the same private configuration as the normal build. Install a C compiler, pkg-config, Go, GStreamer development files including gstreamer-app-1.0 and gstreamer-video-1.0, RTSP, RTP, codec parser and VA plugins, and a compatible VA driver. Check the plugins on the host.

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

From the repository with Chrome, Playwright and psutil installed, run `python compare.py 8944:PID1 8955:PID2` after substituting each trusted local server PID. The benchmark uses private/key, opens all configured previews in a fresh browser context for each server, waits two seconds and samples at roughly half-second intervals for 20 seconds by default. Use `PATIO_SAMPLE_SECONDS=60` for a longer run. CPU is expressed as a percentage of one logical core. PSS covers the server process tree and excludes Chrome. GPU and power readings are optional driver samples from card1 and can include unrelated workloads. The browser jitter buffer measurement excludes camera capture, processing, transport and display time.

### Pilot observations

One sequential run on Linux with a Radeon 760M, six HEVC 640×360 sources and Chrome on the same host. Each row covers about 21 seconds after warmup. The hardware FFmpeg comparison used temporary relay ports. Startup measures login to all tiles playing without preloading. Drops are browser presentation drops across the grid.

| Path | Startup | CPU (% of one core) | PSS | Jitter buffer | Drops | WebRTC freezes | Package sensor |
|---|---:|---:|---:|---:|---:|---:|---:|
| Native VA + Pion | 935 ms | 8.6% | 68 MiB | 120 ms | 18 | 0 | 11.0 W |
| FFmpeg VA + relay | 913 ms | 9.6% | 243 MiB | 121 ms | 2 | 1 | 11.3 W |
| FFmpeg CPU + relay | 915 ms | 26.9% | 304 MiB | 156 ms | 2 | 0 | 9.8 W |

One preview supplied about ten frames per second despite advertising fifteen. Native preserved that cadence. The CPU relay requests a constant fifteen fps, which can duplicate frames. All three runs reported zero WebRTC packet loss. Opening two independent browser contexts on native held the recorder connection count at six. After closing one context all six feeds advanced in the other. Closing both released all six connections.

Native showed a substantial memory advantage. Startup differences were small and presentation drops need more work. These short runs don't establish sustained power, picture quality, scene-to-screen delay, performance on Intel hardware or behavior under concurrent media transcoding.

### Frame timing follow-up

The initial table above describes the original pilot. In repeat trials, Chrome sometimes skipped presentation even when WebRTC reported zero packet loss and zero decoder drops. We also observed uneven arrival timing in the native pipeline. A 246 ms gap was followed by three frames in 17 ms. The previous sender used the last gap as the duration for the next RTP timestamp, carrying isolated stalls into subsequent frames.

The native path now schedules output against the GStreamer clock, applies backpressure at the four-buffer sink and estimates frame intervals from five source timestamp deltas. It rejects isolated spikes while following sustained changes in frame rate. For peers negotiating the WebRTC playout-delay extension, the sender requests a 0–100 ms window. Each peer's extension ID is applied to a copy of the RTP header. Unsupported peers receive the original header. The setting is a request, not a latency guarantee.

Increasing the receiver buffer to 250 ms still produced 19 and 20 presentation drops across two runs. Keeping the original receiver setting and changing only the source timing produced 15 and 5. The best results came after adding the negotiated playout window. The following sequential trials used the same six previews and local Chrome. Each sample lasted roughly 21 seconds after warmup. Startup includes login. Jitter buffer time is a receiver metric.

| Path | Startup | Browser presentation drops / frames | WebRTC freezes | Jitter buffer |
|---|---:|---:|---:|---:|
| Original native, two runs | 938 / 914 ms | 29 / 1774 and 3 / 1778 | 0 / 0 | 128 / 131 ms |
| FFmpeg VA | 916 ms | 16 / 1855 | 0 | 125 ms |
| FFmpeg CPU | 911 ms | 28 / 1937 | 0 | 172 ms |
| Revised native, two runs | 945 / 914 ms | 0 / 1774 and 0 / 1775 | 0 / 1 | 81 / 80 ms |

The freeze in the second revised run lasted 0.26 s. Individual runs vary with source activity and browser scheduling. Presentation drops, freezes and packet loss are separate counters. A low drop count cannot establish uninterrupted video or guarantee the same performance on other hardware.

A separate 60-second validation on the updated local pilot recorded 5,321 frames with zero presentation drops, WebRTC drops, lost packets or freezes. Grid startup was 933 ms. The receiver averaged 82.6 ms in its jitter buffer. Server CPU averaged 9.0% of one core with 77.6 MiB PSS. Five previews delivered 15 fps and one delivered 10 fps.

## Stability and recovery checks

Use a trusted **idle** local native pilot with Chrome, Python, psutil and Playwright installed. Replace `PID` with its process ID. Run the two commands separately. Both read `private/key` by default. Set `PATIO_KEY_FILE` to a local path when the key lives outside the repository.

```sh
python scenarios.py 8955 PID --joins 3
PATIO_SAMPLE_SECONDS=1800 python compare.py 8955:PID
```

The scenario test measures first load, additional viewers, HD and SD switching, recovery and release of recorder inputs. It expects a higher resolution for HD and a direct connection to the recorder on TCP 554. One fault closes a test peer and another detaches one player while its connection remains open. Neither interrupts camera power or recording. The receive-to-display metric uses browser frame metadata and excludes the upstream path. A synchronized physical reference in view is needed to quantify scene-to-screen delay.

The sustained test prints a checkpoint every 30 seconds and reports dropped frames per preview. A reconnect can reset browser counters, so it invalidates the final aggregate. Inspect the checkpoints for changes in the live and peer counts. Compare steady-state memory after warmup and check freezes independently of presentation drops.

On a viewer join, the native engine requests a keyframe from the local VA encoder. Requests are coalesced per feed and limited to one every 400 ms. Passthrough sources continue to depend on the camera’s own keyframes. The browser checks for decoded frame progress and retries a closed connection quickly, with increasing delays during a sustained outage.

### Extended validation with shared viewing and recovery changes

The revised viewer completed 1,800 seconds on the Linux Radeon test host with six previews. Another viewer was active on a separate pilot on the same machine. The measurements below use Chrome and the native process under test. The earlier interrupted run is excluded.

| Measurement | Result |
|---|---:|
| Login to full grid | 921 ms |
| Connected previews at all 60 checkpoints | 6 |
| Reconnects | 0 |
| Presentation drops | 7 of 152,867 (0.005%) |
| WebRTC drops / packets lost | 0 / 0 |
| Freeze count / cumulative duration across tracks | 20 / 5.95 s |
| Mean jitter buffer | 74.7 ms |
| Process CPU, percent of one logical core | 9.23% |
| Mean process PSS | 96.85 MiB |
| Host GPU busy / package sensor | 60.25% / 14.44 W |

Five-minute PSS averages rose from 88.7 to 94.9, 97.8, 99.4, 100.6 and 102.0 MiB. Growth slowed but the run cannot establish a memory ceiling. The GPU and power figures include other host activity.

A separate scenario test on the revised build opened the first grid in 916 ms. Three additional grid opens took 321, 325 and 322 ms, with six simultaneous recorder inputs throughout the shared preview checks. A forced peer closure recovered in 632 ms and a detached player in 5.94 s, including the stall watchdog. All inputs closed when the test viewers left. These faults only simulate a browser-side interruption. The measurements exclude camera capture and physical display latency.

## Optional local video settings

`PATIO_NATIVE_SOFTWARE=1` selects GStreamer avdec_h265, videoconvert and x264enc for HEVC live sources. This option avoids VA-API on hosts with unstable drivers. It costs extra CPU. Check the plugins with gst-inspect-1.0 before enabling it. H.264 passthrough remains unchanged.

`PATIO_REPLAY_CLOCK=1` is an opt-in for tested HEVC recorders. The native build requires gstreamer-rtp-1.0 development headers. Timed replay uses GStreamer rtph265depay, h265parse and matroskamux for a single RTSP connection per camera, then passes compressed video to the existing FFmpeg converter. Thumbnails and downloads use the original path.

On the tested recorder a seek could start several seconds after the requested time. Its first 0xABAC RTP extension carried Unix seconds. Patio accepts only a timestamp inside the requested interval and within eight seconds of the requested start. Other recorders may use a different epoch or omit this extension entirely. The X-Patio-Start response header lets MediaSource players align to the latest actual start across angles. Without a usable timestamp, playback uses the requested start. Browsers using a direct video URL cannot consume the custom header.

Verify alignment against an observable event across cameras. The RTP timestamp has whole-second precision on the tested recorder. Browser playhead agreement alone cannot prove physical synchronization. Previously burned-in clock errors remain visible. Leave the option off for H.264 recordings and incompatible devices.
