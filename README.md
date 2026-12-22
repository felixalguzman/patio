# Patio

A performance-first live and recorded video viewer for Hiseeu recorders using the RTSP paths below. The interface is in Spanish. The host pulls HEVC from the NVR on demand, converts video to H.264 with FFmpeg, and shares each active stream through [go2rtc](https://github.com/AlexxIT/go2rtc) over WebRTC. Home Assistant is optional.

- Multi-camera grid with NVR tag counts, shared group playback and a [performance panel](DESIGN.md)
- Tap a camera for its main stream, switch between SD and HD, or go fullscreen
- Pause or hide the page to close the viewer's connections
- Browse recorder footage by camera and local date, jump to native events and download short MP4 clips
- No audio, duplicate archive, local AI, camera writes or analytics

**Pilot for a trusted LAN.** Keep the NVR, relay and management ports off the public internet. This version uses a single access key. It does not implement individual family accounts, remote access or TURN.

## Run locally

Use x86-64 Linux or an Intel Mac, Go 1.26+, FFmpeg with libx264, curl and a browser with WebRTC H.264 support. The build script tests and compiles Patio and checks the SHA-256 of the downloaded [go2rtc 1.11.0 release](https://github.com/AlexxIT/go2rtc/releases/tag/v1.11.0). Review the scripts before running them.

```sh
git clone https://github.com/felixalguzman/patio.git
cd patio
sh build.sh
mkdir -m 700 private
install -m 600 camera.example.json private/camera.json
```

Edit `private/camera.json` locally. Use an IPv4 address and a view-only account where available. List each desired channel once, in display order, with a nonempty name. The sample uses a documentation address. Supported paths are `/unicast/cN/s1/live` for preview and `/unicast/cN/s0/live` for HD, on RTSP port 554. Check that your recorder uses these paths.

```sh
sh start.sh
```

Open http://127.0.0.1:8944 and enter the generated value from `private/key`. Keep it private. For a headless server, forward the web port over SSH from a client on the same LAN. WebRTC still needs a direct network path to the host. Stop with Ctrl-C. Never share the private directory, which includes credentials, keys and temporary stream files.

## Viewing controls

Tap a camera to open it. **Grabaciones** opens the archive. The three-dot button inside a live camera contains quality and orientation controls. **Espejo** reverses left and right. **Girar 180°** turns the image upside down. Combining both flips the vertical axis. The grid and expanded view use the same setting. Browser storage keeps the selection per origin and channel. For a mirrored default, add `"mirror": true` inside that camera’s object in private/camera.json. Existing local choices take priority.

Orientation is a display transform. Embedded timestamps flip with the picture. Group replay follows the grid orientation. The standalone archive, downloaded clips and other apps keep the original image. Device-native fullscreen players may ignore CSS transforms. The grid’s three-dot button shows connection timing and sign-out.

## Camera groups

Add a `groups` array to individual cameras in the private configuration. For example, two entries in the `cameras` array could look like this.

```json
[
  {"channel": 1, "name": "Gate", "groups": ["Front"]},
  {"channel": 2, "name": "Driveway", "groups": ["Front", "Garden"]}
]
```

Restart Patio after editing. Group order follows first appearance. **Todas** starts with the complete grid. Select a group to keep only its previews connected. Tap a secondary view to promote it, then tap the leading live view for HD. **Más → Rendimiento** shows live frame rates.

Groups of one to three cameras have one timeline with a row per camera. Choose a rolling 1, 6 or 24 hours. Toggle multiple event icons to show any of the selected types. The list icon clears the filters. Each counter shows the number of tags in the current window. Markers use the recorder's native index. Counters include each matching tag, so one incident can have several types. The same timestamp may share a marker. **Sin índice** means a lookup failed. **Parcial** means the person index was unavailable. Counts exclude external detections from Home Assistant. The active group keeps a rolling 24-hour index of tags and recording coverage in tab memory. The newest hour refreshes about every 30 seconds and the longer window refreshes about every ten minutes. Changing filters uses the in-memory index. Green strips show recorded time, hatching indicates missing coverage in the index, and an empty interval offers a jump to the most recent matching tag within the indexed day when available. The full grid queries only the latest hour.

Tap a marker for five seconds of lead-in or scrub any row to seek the group. Arrows step ten seconds and Space toggles playback outside form controls. **En vivo** returns to live streams. Playback replaces the live connections and uses up to three concurrent recorder sessions, one 1280-pixel stream and 640-pixel companion views. The first camera at seek time gets the larger stream. The session limit follows the largest configured group up to three, shared across viewers. With no groups the limit remains one. Larger groups use live view and the standalone archive.

The player aligns elapsed video times from the requested recorder timestamp or the actual start with [native replay timing](NATIVE.md#optional-local-video-settings). Camera clocks, keyframe boundaries, missing footage and recorder behavior can still cause differences. Backgrounding the tab ends group replay. Try `check_groups.py` with a three-camera first group containing a person event in the past 24 hours. Set `PATIO_PORT` and `PATIO_KEY_FILE` for your local pilot.

## Recording playback

Choose **Grabaciones** from the grid or from an open camera. Choose the camera and date in your browser’s local time. Select a time on the timeline or enter a precise time and press **Reproducir**. Changing cameras during playback requests the same time on the new channel. Use the one-minute controls to step through recordings.

Green bands show coverage reported by the NVR. An empty band can also mean missing index data. You can still try playing that time. Colored markers and the event list use native recorder tags. Click an event for up to 10 seconds of lead-in where footage exists. The person filter queries the separate pedestrian index. A channel using only Home Assistant detections may show no native person events. No new detections are generated.

The recorder needs compatible HTTP Digest LAPI endpoints on port 80 and RTSP replay on port 554. Give the configured account read access to the recording index and replay. **Anyone with the Patio key can view and download accessible recordings for the configured channels.** Rotate the key before upgrading if it was previously shared for live-only viewing.

Playback uses silent H.264 at 1280 pixels wide, software encoded on demand. Patio automatically requests the next block after up to ten minutes and skips indexed gaps within the selected day. A block transition may briefly pause the picture. Playback stops at the end of the loaded index. Refresh to see newer footage. Short seeks reuse buffered video where the browser supports it. Other jumps start a new recorder request.

Visible event rows load small stills one at a time from the recorded video. A still may show a nearby keyframe. Playback takes priority over thumbnails. Use **Detener** to release the replay session and resume loading previews. **Descargar minuto** stops playback and requests the current minute of the playback block at playback speed, up to 60 seconds. A download uses one replay slot until it completes. The original footage stays on the recorder. Clip timing may vary with NVR keyframes. Archive availability depends on firmware, retention, permissions and the camera assigned to that channel at the time.

## Video paths

Set the mode before starting the server. There is no automatic hardware fallback. An unsupported mode can prevent playback.

| PATIO_ENCODER | Target | Decoding / encoding |
| --- | --- | --- |
| cpu (default) | Linux or macOS | software / libx264 |
| qsv | Intel Linux | HEVC Quick Sync / H.264 Quick Sync |
| vaapi | Linux with supported drivers | VAAPI / H.264 VAAPI |
| videotoolbox | Intel macOS | software HEVC / H.264 VideoToolbox |

For example, `PATIO_ENCODER=qsv sh start.sh`. Linux GPU modes require access to /dev/dri/renderD128 and a compatible FFmpeg on PATH. Use a non-root account. The QSV and VideoToolbox paths assume HEVC input. Hardware paths are experimental. Test in the intended user session before setting up unattended hosting.

## Faster preview startup

The default is on-demand. Set `PATIO_PRELOAD=1` to keep only the preview streams running on the server. With preloading enabled, the NVR and GPU stay busy even with no viewers. The browser still disconnects on pause or when hidden. During a main-stream visit the grid retains its browser connections for up to 15 seconds for fast return. A small SD indicator identifies the live preview while HD connects.

If all camera profiles use the same known rate, set a top-level `"frameRate": 15` in private/camera.json for 15 fps. This sets the outbound constant frame rate and avoids relying on a short RTSP probe. Choose the actual camera rate or omit the setting for automatic detection. No camera or NVR settings are written.

Tested Intel Linux command with FFmpeg 8.1.3 and a compatible render device:

```sh
PATIO_ENCODER=qsv PATIO_PRELOAD=1 sh start.sh
```

The Quick Sync path paces incoming video, removes supplemental H.264 metadata from the converted output and uses short keyframe intervals on warm previews. It needs FFmpeg support for `readrate_initial_burst`, `readrate_catchup` and `filter_units`. Browser buffering can trade some latency for smoother playback.

## Performance checks

Run `go test ./...` for offline tests. With Chrome and Python Playwright installed, run `python3 check.py` from the repository while Patio is running locally. The browser opens all configured cameras and the first main stream. The page reports time from starting the connections to detecting playback. The script also includes login and UI overhead. Neither measures scene-to-screen latency.
Set `PATIO_EVENT_CHANNEL` to a configured channel number with recorded events today to include a thumbnail, playback startup and buffered rewind check.

Set `PATIO_SAMPLE_MS=30000` to sample presentation drops for 30 seconds after the first 1.5 seconds. Run the same check multiple times, both at idle and during a real media transcode. Browser presentation drops, decoder drops and packet loss are different metrics.

A six-camera Linux Quick Sync trial with warm previews reached the grid in 0.86 seconds from login during one concurrent media transcode. Across five opens under increasing CPU pressure the range was 0.84–2.33 seconds. Warm previews used about 5% of total host CPU and 377 MiB combined process RSS with no viewers in one sample. Results are hardware and load dependent. Test sustained workloads and watch temperatures before choosing an always-on configuration.

## Network boundaries

- The UI defaults to loopback. To serve a trusted LAN directly, provide a browser-trusted certificate and matching private key as private/cert.pem and private/key.pem. Set PATIO_ADDR to a specific private IP and port. The browser must trust that address. Keep the host firewall limited to trusted clients.
- The relay API and RTSP listeners use loopback ports 11984 and 18554. Local users can reach them. Use a trusted host. WebRTC media uses TCP and UDP 18555 on the host interfaces.
- To revoke pilot sessions, stop Patio, remove private/key and restart. Browser sign-out only clears the current cookie. A shared access key is unsuitable for individually revocable family access.
- For planned family access, see [Access design](ACCESS.md).

See the [experimental Linux native engine](NATIVE.md) for a loopback-only live video alternative and comparison instructions.

The bundled Barlow Condensed and IBM Plex Mono fonts are distributed under the SIL Open Font License. See [font licenses](web/fonts/).
