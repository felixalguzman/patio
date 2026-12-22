"""Local Linux benchmark. Pass each running Patio instance as port:pid."""

import json
import os
import statistics
import sys
import time
from pathlib import Path

import psutil
from playwright.sync_api import sync_playwright

seconds = int(os.environ.get("PATIO_SAMPLE_SECONDS", "20"))
if seconds < 1:
    raise ValueError("Sample duration must be positive")

with sync_playwright() as p:
    b = p.chromium.launch(channel="chrome")
    for target in sys.argv[1:]:
        port, pid = map(int, target.split(":"))
        if not any(
            c.laddr.ip == "127.0.0.1" and c.laddr.port == port and c.status == "LISTEN"
            for c in psutil.Process(pid).net_connections(kind="tcp")
        ):
            raise ValueError("Expected a Patio listener on loopback")
        page = b.new_page()
        page.add_init_script(
            """window.pcs=[];window.RTCPeerConnection=class extends RTCPeerConnection{constructor(...args){super(...args);pcs.push(this)}}"""
        )
        page.goto(f"http://127.0.0.1:{port}")
        page.fill(
            "input[type=password]",
            Path(os.getenv("PATIO_KEY_FILE", "private/key")).read_text().strip(),
        )
        start = time.monotonic()
        page.click("form button")
        page.locator(".tile").first.wait_for()
        page.locator("section .live").nth(page.locator(".tile").count() - 1).wait_for(
            timeout=16000
        )
        print(port, "startup", round(time.monotonic() - start, 3), flush=True)
        page.wait_for_timeout(2000)

        def quality(page=page):
            return page.evaluate(
                """async () => {
                  const videos = document.querySelectorAll('section video');
                  const q = Array.from(videos, v => v.getVideoPlaybackQuality());
                  const reports = await Promise.all(pcs.map(p => p.getStats()));
                  const rows = reports.flatMap(report =>
                    [...report.values()].filter(x => x.type === 'inbound-rtp'));
                  const keys = ['jitterBufferDelay', 'jitterBufferEmittedCount',
                    'framesDecoded', 'framesDropped', 'packetsLost', 'freezeCount',
                    'totalFreezesDuration'];
                  return [q.map(x => x.totalVideoFrames), q.map(x => x.droppedVideoFrames),
                    ...keys.map(k => rows.reduce((a, r) => a + (r[k] || 0), 0))];
                }"""
            )

        def sample(pid=pid):
            proc = psutil.Process(pid)
            group = [proc] + proc.children(recursive=True)
            return sum(sum(x.cpu_times()[:2]) for x in group), sum(
                x.memory_full_info().pss for x in group
            ) / 1048576

        a = quality()
        t = time.monotonic()
        cpu, _ = sample()
        ram = []
        power = []
        gpu = []
        dev = Path("/sys/class/drm/card1/device")
        checkpoint = a
        elapsed = 0
        prev_cpu = cpu
        peers = page.evaluate("pcs.length")
        next_report = min(30, seconds)
        while time.monotonic() - t < seconds:
            page.wait_for_timeout(500)
            end, r = sample()
            ram.append(r)
            sensor = next(dev.glob("hwmon/*/power1_average"), None)
            power.append(float(sensor.read_text()) / 1e6 if sensor else float("nan"))
            busy = dev / "gpu_busy_percent"
            gpu.append(float(busy.read_text()) if busy.exists() else float("nan"))
            if time.monotonic() - t >= next_report:
                current = quality()
                when = time.monotonic() - t
                frames = [y - x for x, y in zip(checkpoint[0], current[0])]
                drops = [y - x for x, y in zip(checkpoint[1], current[1])]
                print(
                    json.dumps(
                        {
                            "seconds": round(when, 2),
                            "frames": frames,
                            "drops": drops,
                            "cpu": round(100 * (end - prev_cpu) / (when - elapsed), 2),
                            "pss": round(r, 2),
                            "gpu": busy.exists() and gpu[-1],
                            "power": round(power[-1], 2) if sensor else None,
                            "peers": page.evaluate("pcs.length"),
                            "live": page.locator("section .live").count(),
                            "decoded": current[4] - checkpoint[4],
                            "lost": current[6] - checkpoint[6],
                            "freezes": current[7] - checkpoint[7],
                            "frozenSeconds": round(current[8] - checkpoint[8], 3),
                        }
                    ),
                    flush=True,
                )
                checkpoint, elapsed, prev_cpu = current, when, end
                next_report = min(next_report + 30, seconds)
        delta = time.monotonic() - t
        z = quality()
        if peers != page.evaluate("pcs.length"):
            raise RuntimeError(
                "Preview reconnected. Counters may have reset, see checkpoints."
            )
        print(
            port,
            "CPU cores%,PSS MiB,PPT W,GPU%",
            [
                round(v, 2)
                for v in (
                    (end - cpu) * 100 / delta,
                    statistics.mean(ram),
                    statistics.mean(power),
                    statistics.mean(gpu),
                )
            ],
            flush=True,
        )
        total = [y - x for x, y in zip(a[0], z[0])]
        dropped = [y - x for x, y in zip(a[1], z[1])]
        if not all(total) or len(total) != page.locator(".tile").count():
            raise RuntimeError("Missing or stalled preview")
        print(
            "fps",
            [round(n / delta, 1) for n in total],
            "drops",
            dropped,
            "presentation drops/total",
            f"{sum(dropped)}/{sum(total)} ({sum(dropped) / sum(total):.3%})",
            "jitter ms",
            round(1000 * (z[2] - a[2]) / (z[3] - a[3]), 1) if z[3] > a[3] else None,
            "decoded/drop/lost/freeze/sec",
            [round(y - x, 2) for x, y in zip(a[4:], z[4:])],
            flush=True,
        )
        page.close()
        time.sleep(5)
    b.close()
