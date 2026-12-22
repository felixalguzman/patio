"""Test a configured three-camera group with NVR person events in the past day."""

import os
from pathlib import Path
from time import monotonic
from playwright.sync_api import sync_playwright


def check(page):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto("http://127.0.0.1:" + str(int(os.getenv("PATIO_PORT", "8944"))))
    page.fill(
        "input[type=password]",
        Path(os.getenv("PATIO_KEY_FILE", "private/key")).read_text().strip(),
    )
    page.click("form button")
    page.locator(".tile.live").nth(page.locator(".tile").count() - 1).wait_for()
    groups = page.locator("#groups button")
    groups.nth(1).click()
    page.wait_for_function("()=>document.querySelectorAll('.tile.live').length===3")
    assert page.locator(".tile:visible").count() == 3
    page.select_option("#windowSize", "86400")
    page.click('#kind [data-type="person"]')
    page.locator(".track button").first.wait_for()
    assert all(
        "Persona" in x
        for x in page.locator(".track button").evaluate_all("bs=>bs.map(b=>b.title)")
    )
    print("Person markers", page.locator(".track button").count())
    assert page.locator(".coverage i").count()
    page.click('#kind [data-type="motion"]')
    assert page.locator('#kind [aria-pressed="true"]').count() == 2
    page.click('#kind [data-type="motion"]')
    for width, height in [
        (320, 640),
        (390, 844),
        (768, 1024),
        (844, 390),
        (1024, 768),
        (1440, 960),
    ]:
        page.set_viewport_size(dict(width=width, height=height))
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (
            width
        )
        if os.getenv("PATIO_SHOTS"):
            page.screenshot(path=f"dist/group{width}.jpg", full_page=True)
    page.locator('.tile[data-rank="1"]:visible').click()
    start = monotonic()
    page.click("#prevTag")
    page.wait_for_function(
        "()=>document.querySelectorAll('video.replay').length===3 && [...document.querySelectorAll('video.replay')].every(v=>v.currentTime>0)"
    )
    print("Three replay streams started in", round(monotonic() - start, 3))
    assert not page.locator(".tile.live").count()
    page.wait_for_timeout(5000)
    times = page.locator("video.replay").evaluate_all(
        "vs=>vs.map(v=>Number(v.dataset.start||0)+v.currentTime)"
    )
    print("Playhead spread", round(max(times) - min(times), 3))
    assert (
        page.locator("video.replay").evaluate_all("vs=>vs.every(v=>v.currentTime>4)")
        and max(times) - min(times) < 0.5
    )
    page.click("#toggleReplay")
    assert page.locator("video.replay").evaluate_all("vs=>vs.every(v=>v.paused)")
    page.keyboard.press("Space")
    page.wait_for_function(
        "()=>[...document.querySelectorAll('video.replay')].every(v=>!v.paused)"
    )
    page.keyboard.press("ArrowLeft")
    page.wait_for_function(
        "()=>[...document.querySelectorAll('video.replay')].every(v=>v.currentTime>0 && v.currentTime<8)"
    )
    page.click("#returnLive")
    page.locator(".tile.live").nth(2).wait_for()
    assert not page.locator("video.replay").count()
    for i in range(2, groups.count()):
        groups.nth(i).click()
        page.wait_for_function(
            "()=>document.querySelectorAll('.tile.live').length===document.querySelectorAll('.tile:not([hidden])').length"
        )
    groups.first.click()
    page.locator(".tile.live").nth(page.locator(".tile").count() - 1).wait_for()
    assert not errors, errors
    print("Group switching, replay, pause, seek and live return passed")


if __name__ == "__main__":
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome")
        check(browser.new_page())
        browser.close()
