"""Check photo editing and manual capture while subject detection is unavailable."""
import argparse
import os

from playwright.sync_api import expect, sync_playwright


def start_camera(page):
    page.get_by_role("button", name="カメラで撮る").click()
    page.get_by_role("button", name="カメラを開始").click()
    expect(page.locator("#camera-grid")).to_be_visible()


def capture_and_edit(page):
    page.get_by_role("button", name="撮影する").click()
    expect(page.locator("#editor-view")).to_be_visible()
    expect(page.get_by_role("button", name="JPEGを保存")).to_be_enabled()


def check_fallbacks(browser, url):
    page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    worker_requests = []
    errors = []
    page.on("request", lambda request: worker_requests.append(request.url)
            if request.url.endswith("/detector-worker.js") else None)
    page.on("pageerror", lambda error: errors.append(str(error)))
    assert page.goto(url).ok

    page.get_by_role("button", name="見本で試す").click()
    expect(page.get_by_role("button", name="JPEGを保存")).to_be_enabled()
    assert not worker_requests

    page.get_by_role("button", name="カメラで撮る").click()
    detection = page.get_by_role("checkbox", name="被写体の自動検出を使う")
    detection.uncheck()
    page.get_by_role("button", name="カメラを開始").click()
    expect(page.locator("#detection-status")).to_contain_text("自動検出はオフ")
    expect(page.locator("#subject-mode")).to_be_hidden()
    capture_and_edit(page)
    assert not worker_requests

    # Hold the worker download open so the test can exercise the loading state.
    waiting = []
    page.route("**/detector-worker.js", lambda route: waiting.append(route))
    start_camera(page)
    expect(page.locator("#detection-status")).to_contain_text("自動検出はオフ")
    with page.expect_request("**/detector-worker.js"):
        detection.check()
    expect(page.locator("#detection-status")).to_contain_text("準備中")
    expect(page.get_by_role("button", name="撮影する")).to_be_enabled()
    assert len(waiting) == 1
    capture_and_edit(page)

    waiting[0].abort()
    page.unroute("**/detector-worker.js")
    page.context.route("**/models/nanodet-416-int8.onnx", lambda route: route.abort())
    start_camera(page)
    expect(page.locator("#detection-status")).to_contain_text("検出を利用できません")
    expect(page.locator("#camera-grid")).to_be_visible()
    capture_and_edit(page)

    assert not errors, errors
    page.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", nargs="?", default="http://127.0.0.1:3000/")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            executable_path=os.environ.get("CHROMIUM_PATH"),
            args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
        )
        check_fallbacks(browser, args.url)
        browser.close()
    print("Passed: photo editing and manual capture with detection off, pending, and failed.")


if __name__ == "__main__":
    main()
