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
    page.wait_for_timeout(3000)
    print("Preview width and dropped frames:", page.locator("section video").evaluate_all(
        "vs=>vs.map(v=>[v.videoWidth,v.getVideoPlaybackQuality().droppedVideoFrames])"
    ))
    start = monotonic()
    page.locator(".tile").first.click()
    page.locator("dialog .live").wait_for(timeout=15000)
    dimensions = page.locator("dialog video").evaluate("v=>[v.videoWidth,v.videoHeight]")
    print(f"Main stream {dimensions}: {monotonic() - start:.2f}s")
    page.click("#back")
    page.click("#pause")
    assert page.locator("video").evaluate_all("vs=>vs.every(v=>!v.srcObject)")
    print("Pause released all browser tracks")


if __name__ == "__main__":
    with sync_playwright() as p:
        browser = p.chromium.launch(channel=os.getenv("PATIO_BROWSER", "chrome"))
        try:
            run(browser)
        finally:
            browser.close()
