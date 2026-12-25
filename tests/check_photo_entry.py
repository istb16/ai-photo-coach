"""Check the first screen, file input and camera entry in Chromium."""
import argparse
import os
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


PHOTO = Path(__file__).resolve().parent / "fixtures/composition/pizza.jpg"


def in_viewport(page, locator):
    bounds = locator.bounding_box()
    assert bounds and bounds["height"] >= 44 and bounds["y"] >= 0, bounds
    assert bounds["y"] + bounds["height"] <= page.viewport_size["height"], bounds


def check_mobile(browser, url, width, height):
    page = browser.new_page(
        viewport={"width": width, "height": height}, is_mobile=True, has_touch=True,
    )
    outbound = []
    page.on("request", lambda request: outbound.append(request.url)
            if urlsplit(request.url).scheme in {"http", "https"} else None)
    page.add_init_script("""
      window.mediaStarts = 0;
      const video = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = constraints => {
        window.mediaStarts += 1;
        return video(constraints);
      };
    """)
    assert page.goto(url, wait_until="networkidle").ok
    pick = page.get_by_role("button", name="写真を選ぶ", exact=True)
    camera = page.get_by_role("button", name="カメラで撮る", exact=True)
    in_viewport(page, pick)
    in_viewport(page, camera)
    expect(page.locator("#editor-workspace")).to_be_hidden()
    assert page.evaluate("window.scrollY === 0 && document.documentElement.scrollWidth === window.innerWidth")
    assert page.evaluate("window.mediaStarts") == 0
    before = list(outbound)
    with page.expect_file_chooser() as chooser:
        pick.click()
    chooser.value.set_files(PHOTO)
    expect(page.locator("#preview")).to_be_visible()
    expect(page.locator("#photo-start")).to_be_hidden()
    expect(page.locator("#output-modes")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth === window.innerWidth")
    assert outbound == before, outbound[len(before):]

    if width == 390:
        camera.click()
        expect(page.locator("#camera-start")).to_be_visible()
        expect(page.locator("#shutter")).to_be_hidden()
        assert page.evaluate("window.mediaStarts") == 0
        page.locator("#detection-enabled").uncheck()
        page.locator("#camera-start").click()
        expect(page.locator("#shutter")).to_be_enabled()
        assert page.evaluate("window.mediaStarts") == 1
        expect(page.locator("#camera-view")).to_be_visible()
        page.locator("#shutter").click()
        expect(page.locator("#preview")).to_be_visible()
        with page.expect_download() as jpeg:
            page.get_by_role("button", name="JPEGを保存").click()
        assert jpeg.value.path().read_bytes().startswith(b"\xff\xd8")
    page.close()


def check_desktop(browser, url):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    assert page.goto(url, wait_until="networkidle").ok
    pick = page.get_by_role("button", name="写真を選ぶ", exact=True)
    camera = page.get_by_role("button", name="カメラで撮る", exact=True)
    in_viewport(page, pick)
    in_viewport(page, camera)
    page.get_by_role("link", name="撮影ガイド", exact=True).focus()
    page.keyboard.press("Tab")
    expect(page.locator(".privacy-note summary")).to_be_focused()
    page.keyboard.press("Tab")
    expect(pick).to_be_focused()
    page.keyboard.press("Tab")
    expect(camera).to_be_focused()

    data = page.evaluate_handle("""bytes => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes)], "dropped.jpg", {type: "image/jpeg"}));
      return transfer;
    }""", list(PHOTO.read_bytes()))
    drop = page.locator("#start-drop")
    drop.dispatch_event("dragover", {"dataTransfer": data})
    expect(drop).to_have_attribute("data-dragging", "")
    drop.dispatch_event("drop", {"dataTransfer": data})
    expect(page.locator("#preview")).to_be_visible()
    expect(page.locator("#photo-start")).to_be_hidden()
    expect(page.locator("#source-size")).to_contain_text("px")
    page.locator('input[name="instagram-format"][value="story"]').check()
    expect(page.locator("#preview-ratio")).to_have_text("9:16")
    page.locator('input[name="purpose"][value="original"]').check()
    expect(page.locator("#preview-ratio")).to_have_text("元の比率")
    page.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", nargs="?", default="http://127.0.0.1:3000/")
    url = parser.parse_args().url
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            executable_path=os.environ.get("CHROMIUM_PATH"),
            args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
        )
        check_mobile(browser, url, 320, 568)
        check_mobile(browser, url, 390, 844)
        check_desktop(browser, url)
        browser.close()
    print("Chromium: photo and camera above the fold, keyboard access, drop, manual shutter, and JPEG export passed.")
