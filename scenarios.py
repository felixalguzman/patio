"""Exercise shared native viewing, HD switching and browser-side failure recovery."""

import argparse
import json
import os
import statistics
import time
from pathlib import Path

import psutil
from playwright.sync_api import sync_playwright


def report(**values):
    print(json.dumps(values), flush=True)


def inputs(process):
    return sum(
        c.status == "ESTABLISHED" and bool(c.raddr) and c.raddr.port == 554
        for c in process.net_connections(kind="tcp")
    )


def open_grid(browser, url, key):
    page = browser.new_page()
    page.add_init_script("""
        window.peers = [];
        window.RTCPeerConnection = class extends RTCPeerConnection {
          constructor(...args) { super(...args); peers.push(this); }
        };
    """)
    page.goto(url)
    page.fill("input[type=password]", key)
    start = time.monotonic()
    page.click("form button")
    page.locator(".tile").first.wait_for()
    count = page.locator(".tile").count()
    page.locator("section .live").nth(count - 1).wait_for(timeout=16000)
    report(grid_ms=round(1000 * (time.monotonic() - start)), cameras=count)
    return page


def switch(page, selector, label):
    start = time.monotonic()
    if not selector.is_visible():
        page.click("#cameraOptions summary")
    selector.click()
    page.locator("dialog .live").wait_for(timeout=16000)
    ms = round(1000 * (time.monotonic() - start))
    size = page.locator("article video:not(.preview)").evaluate(
        "v=>[v.videoWidth,v.videoHeight]"
    )
    if not all(size) or page.locator("article .preview").count():
        raise RuntimeError("Waiting for full video")
    report(switch=label, ms=ms, size=size)
    return size


def recover(page, mode):
    # Simulate a closed peer or a stalled player on one tile in this page only.
    page.evaluate(
        """mode => {
        const v = document.querySelector('section video');
        const track = v.srcObject.getVideoTracks()[0];
        const peer = peers.find(p => p.getReceivers().some(r => r.track === track));
        window.originalTrack = track;
        window.cutAt = performance.now();
        if (mode === "close") peer.close();
        else v.srcObject = null;
    }""",
        mode,
    )
    deadline = time.monotonic() + 23
    while time.monotonic() < deadline:
        elapsed = page.evaluate("""() => {
            const v = document.querySelector('section video');
            const t = v.srcObject?.getVideoTracks()[0];
            if (t && t !== originalTrack && v.closest('.live') && v.currentTime > 0)
                return Math.round(performance.now()-cutAt);
        }""")
        if elapsed:
            report(interruption=mode, recovered_ms=elapsed)
            return
        page.wait_for_timeout(50)
    raise RuntimeError("Preview did not recover")


def check_presentation(page):
    # Presentation timestamps use the same browser clock as receiveTime.
    samples = page.evaluate("""async () => {
        const videos = [...document.querySelectorAll('section video')];
        const samples = videos.map(() => []);
        const ids = videos.map((video,i) => {
            function record(now, meta) {
                const delay = meta.expectedDisplayTime - meta.receiveTime;
                if (Number.isFinite(delay)) samples[i].push(delay);
                ids[i] = video.requestVideoFrameCallback(record);
            }
            return video.requestVideoFrameCallback(record);
        });
        await new Promise(resolve => setTimeout(resolve, 3000));
        videos.forEach((video,i)=>video.cancelVideoFrameCallback(ids[i]));
        return samples;
    }""")
    if not samples or min(map(len, samples)) < 2:
        raise RuntimeError("Missing receive-to-display timing")
    report(
        receive_to_display_ms=[
            {
                "frames": len(row),
                "median": round(statistics.median(row), 1),
                "p95": round(
                    statistics.quantiles(row, n=100, method="inclusive")[94], 1
                ),
            }
            for row in samples
        ]
    )


def run(browser, port, proc, key, joins, quick):
    url = f"http://127.0.0.1:{port}"
    # Allow previous WebRTC contexts to finish asynchronous ICE teardown.
    for _ in range(30):
        if inputs(proc) == 0:
            break
        time.sleep(0.5)
    existing = inputs(proc)
    if existing:
        raise RuntimeError("Run against an idle native pilot for a cold-start result")
    first = open_grid(browser, url, key)
    count = first.locator(".tile").count()
    if count == 0:
        raise RuntimeError("Empty grid")
    if inputs(proc) != count:
        raise RuntimeError("Expected one native RTSP input per camera")
    for _ in range(joins):
        second = open_grid(browser, url, key)
        try:
            report(viewers=2, rtsp=inputs(proc))
            if inputs(proc) != count:
                raise RuntimeError("Second viewer opened duplicate inputs")
        finally:
            second.close()
        first.wait_for_timeout(500)
    if not quick:
        hd = switch(first, first.locator(".tile").first, "HD")
        if (
            first.locator("#cameraTitle").inner_text()
            != first.locator(".tile .caption span").first.inner_text()
        ):
            raise RuntimeError("Camera title mismatch")
        first.click("#cameraOptions summary")
        mirror = first.locator("#mirror")
        initial = mirror.get_attribute("aria-pressed")
        mirror.click()
        if mirror.get_attribute("aria-pressed") == initial:
            raise RuntimeError("Mirror did not toggle")
        mirror.click()
        first.keyboard.press("Escape")
        if not first.locator("dialog").is_visible() or mirror.is_visible():
            raise RuntimeError("Escape did not close options independently")
        sd = switch(first, first.locator("#quality"), "SD")
        again = switch(first, first.locator("#quality"), "HD again")
        if hd != again or hd[0] <= sd[0]:
            raise RuntimeError("Unexpected HD or SD dimensions")
        first.click("#back")
        first.locator("section .live").nth(count - 1).wait_for()
        recover(first, "close")
        first.wait_for_timeout(5500)
        recover(first, "stall")
    check_presentation(first)
    first.close()
    for _ in range(30):
        if inputs(proc) == existing:
            break
        time.sleep(0.5)
    report(inputs_before=existing, inputs_after=inputs(proc))
    if inputs(proc) != existing:
        raise RuntimeError("Native input count did not return to baseline")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port", type=int)
    parser.add_argument("pid", type=int)
    parser.add_argument("--joins", type=int, default=1)
    parser.add_argument("--grid-only", action="store_true")
    args = parser.parse_args()
    proc = psutil.Process(args.pid)
    if not any(
        c.status == "LISTEN" and c.laddr.ip == "127.0.0.1" and c.laddr.port == args.port
        for c in proc.net_connections(kind="tcp")
    ):
        parser.error("Expected a trusted local Patio listener")
    key = Path(os.getenv("PATIO_KEY_FILE", "private/key")).read_text().strip()
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome")
        try:
            run(browser, args.port, proc, key, args.joins, args.grid_only)
        finally:
            browser.close()
