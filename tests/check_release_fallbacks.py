"""Check manual capture, detection fallbacks and recovery from camera permission changes."""
import argparse
import os
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright

from check_photo_privacy import FIXTURES, check_jpeg, download, load_photo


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
    detection = page.get_by_role("checkbox", name="自動検出", exact=True)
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


def check_camera_recovery(browser, url):
    page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script("""
        const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        window.cameraPermission = "denied";
        navigator.mediaDevices.getUserMedia = async constraints => {
            if (window.cameraPermission === "denied") {
                throw new DOMException("Permission denied by test", "NotAllowedError");
            }
            if (window.cameraPermission === "pending") {
                await new Promise(resolve => { window.allowCamera = resolve; });
            }
            window.testCameraStream = await getUserMedia(constraints);
            const track = window.testCameraStream.getVideoTracks()[0];
            const stop = track.stop.bind(track);
            track.stop = () => {
                stop();
                document.documentElement.dataset.cameraReleased = track.readyState;
            };
            return window.testCameraStream;
        };
    """)
    assert page.goto(url).ok
    camera = page.get_by_role("button", name="カメラで撮る")
    start = page.get_by_role("button", name="カメラを開始")
    edit = page.get_by_role("button", name="写真を整える")
    video = page.locator("#camera-video")
    camera.click()
    start.click()
    expect(page.locator("#camera-advice")).to_contain_text("許可されませんでした")
    expect(start).to_be_enabled()

    edit.click()
    with ZipFile(FIXTURES) as archive:
        load_photo(page, archive, "03-orientation-6.jpg")
    expect(page.locator("#source-size")).to_have_text("1200 × 1600 px")
    jpeg = download(page, "JPEGを保存").read_bytes()
    page.locator("#photo-input").dispatch_event("cancel")
    assert download(page, "JPEGを保存").read_bytes() == jpeg

    page.evaluate('window.cameraPermission = "pending"')
    camera.click()
    page.get_by_role("checkbox", name="自動検出", exact=True).uncheck()
    start.click()
    expect(page.get_by_role("button", name="カメラに接続中")).to_be_disabled()
    edit.click()
    page.evaluate("window.allowCamera()")
    # Observe the actual fake-video track. It must end even if permission arrives late.
    expect(page.locator("html")).to_have_attribute("data-camera-released", "ended")
    assert video.evaluate("video => video.srcObject === null")
    assert download(page, "JPEGを保存").read_bytes() == jpeg

    page.locator("#output-modes").get_by_text("ストーリー", exact=True).click()
    page.evaluate('window.cameraPermission = "granted"')
    start_camera(page)
    page.get_by_role("button", name="カメラを停止").click()
    assert page.evaluate("window.testCameraStream.getVideoTracks()[0].readyState") == "ended"
    assert video.evaluate("video => video.srcObject === null")
    start.click()
    capture_and_edit(page)
    check_jpeg(download(page, "JPEGを保存"), (1080, 1920))
    assert page.evaluate("window.testCameraStream.getVideoTracks()[0].readyState") == "ended"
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
        check_camera_recovery(browser, args.url)
        browser.close()
    print("Passed: detection fallbacks, permission recovery, photo picker cancellation and manual capture.")


if __name__ == "__main__":
    main()
