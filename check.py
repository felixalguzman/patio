"""Run against a local Patio pilot with Playwright and Chrome installed."""
import os
from pathlib import Path
from time import monotonic

from playwright.sync_api import sync_playwright


def run(browser):
    page = browser.new_page()
    page.goto("http://127.0.0.1:8944")
    page.fill("input", Path("private/key").read_text().strip())
    start = monotonic()
    page.click("form button")
    page.locator(".tile").first.wait_for()
    count = page.locator(".tile").count()
    page.locator("section .live").nth(count - 1).wait_for(timeout=15000)
    print(f"All {count} previews from login: {monotonic() - start:.2f}s")
    def quality():
        return page.locator("section video").evaluate_all(
            """vs=>vs.map(v=>{const q=v.getVideoPlaybackQuality();
            return [q.totalVideoFrames,q.droppedVideoFrames]})"""
        )

    page.wait_for_timeout(1500)
    before = quality()
    page.wait_for_timeout(int(os.getenv("PATIO_SAMPLE_MS", "5000")))
    after = quality()
    print("Steady-state frames and presentation drops per camera:",
          [[a-b, c-d] for (a,c),(b,d) in zip(after,before)])
    print("Preview width and dropped frames:", page.locator("section video").evaluate_all(
        "vs=>vs.map(v=>[v.videoWidth,v.getVideoPlaybackQuality().droppedVideoFrames])"
    ))
    start = monotonic()
    page.locator(".tile").first.click()
    page.locator("dialog .live").wait_for(timeout=15000)
    dimensions = page.locator("dialog video").evaluate("v=>[v.videoWidth,v.videoHeight]")
    print(f"Main stream {dimensions}: {monotonic() - start:.2f}s")
    assert page.locator("dialog .preview").count() == 0
    page.click("#back")
    page.click("#pause")
    assert page.locator("video").evaluate_all("vs=>vs.every(v=>!v.srcObject)")
    print("Pause released all browser tracks")


    if channel := os.getenv("PATIO_EVENT_CHANNEL"):
        check_archive(page, channel)


def check_archive(page, channel):
    """Use a channel with recorded events today and a working replay endpoint."""
    plays = []
    page.on("request", lambda r: plays.append(monotonic())
            if "/archive/play/" in r.url else None)
    page.click("#archiveOpen")
    page.select_option("#channel", channel)
    page.locator("#events img.ready").first.wait_for()
    start = monotonic()
    page.locator("#events img.ready").first.click()
    def wait_until(seconds):
        deadline = monotonic() + 20
        while monotonic() < deadline:
            if page.locator("#recorded").evaluate("v => v.currentTime") > seconds:
                return
            page.wait_for_timeout(100)
        raise AssertionError("Replay did not advance")

    wait_until(0)
    print(f"Event to playback: {monotonic() - start:.2f}s")
    wait_until(6)
    page.locator("#position").evaluate("""slider => {
        slider.valueAsNumber -= 3;
        slider.dispatchEvent(new Event('change'));
    }""")
    page.wait_for_timeout(500)
    elapsed = page.locator("#recorded").evaluate("v => v.currentTime")
    assert len(plays) == 1 and 1 < elapsed < 5, "Buffered rewind failed"
    print("Buffered rewind reused the replay session")
    page.click("#stopReplay")
    page.click("#toLive")


if __name__ == "__main__":
    with sync_playwright() as p:
        browser = p.chromium.launch(channel=os.getenv("PATIO_BROWSER", "chrome"))
        try:
            run(browser)
        finally:
            browser.close()
