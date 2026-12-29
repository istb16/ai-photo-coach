"""Check manual capture, detection fallbacks and recovery from camera permission changes."""
from zipfile import ZipFile

from playwright.sync_api import expect

from browser_support import (
    FIXTURES, PHONE, check_jpeg, download, load_photo, open_browser, open_camera, parse_arguments, record_errors,
    select_format, set_camera_option,
)


def open_running_camera(page):
    open_camera(page)
    page.get_by_role("button", name="カメラを開始").click()
    expect(page.locator("#camera-grid")).to_be_visible()


def capture_and_edit(page):
    page.get_by_role("button", name="撮影する").click()
    page.get_by_role("button", name="調整する").click()
    expect(page.locator("#editor-view")).to_be_visible()
    expect(page.get_by_role("button", name="JPEGを保存")).to_be_enabled()


def check_fallbacks(browser, url):
    page = browser.new_page(**PHONE)
    worker_requests = []
    page.on("request", lambda request: worker_requests.append(request.url)
            if request.url.endswith("/detector-worker.js") else None)
    errors = record_errors(page)
    assert page.goto(url).ok

    page.get_by_role("button", name="見本で試す").click()
    expect(page.get_by_role("button", name="JPEGを保存")).to_be_enabled()
    assert not worker_requests

    open_camera(page)
    set_camera_option(page, "自動検出", False)
    page.get_by_role("button", name="カメラを開始").click()
    expect(page.locator("#detection-status")).to_contain_text("自動検出はオフ")
    expect(page.locator("#subject-mode")).to_be_visible()
    capture_and_edit(page)
    assert not worker_requests

    # Hold the worker download open so the test can exercise the loading state.
    waiting = []
    page.route("**/detector-worker.js", lambda route: waiting.append(route))
    open_running_camera(page)
    expect(page.locator("#detection-status")).to_contain_text("自動検出はオフ")
    with page.expect_request("**/detector-worker.js"):
        set_camera_option(page, "自動検出", True)
    expect(page.locator("#detection-status")).to_contain_text("準備中")
    expect(page.get_by_role("button", name="撮影する")).to_be_enabled()
    assert len(waiting) == 1
    capture_and_edit(page)

    waiting[0].abort()
    page.unroute("**/detector-worker.js")
    page.context.route("**/models/nanodet-plus-416.59034478.onnx", lambda route: route.abort())
    open_running_camera(page)
    expect(page.locator("#detection-status")).to_contain_text("検出を利用できません")
    expect(page.locator("#camera-grid")).to_be_visible()
    capture_and_edit(page)

    assert not errors, errors
    page.close()


def check_camera_recovery(browser, url):
    page = browser.new_page(**PHONE)
    errors = record_errors(page)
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
    start = page.get_by_role("button", name="カメラを開始")
    edit = page.get_by_role("button", name="写真を整える")
    video = page.locator("#camera-video")
    open_camera(page)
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
    open_camera(page)
    set_camera_option(page, "自動検出", False)
    start.click()
    expect(page.get_by_role("button", name="カメラに接続中")).to_be_disabled()
    edit.click()
    page.evaluate("window.allowCamera()")
    # Observe the actual fake-video track. It must end even if permission arrives late.
    expect(page.locator("html")).to_have_attribute("data-camera-released", "ended")
    assert video.evaluate("video => video.srcObject === null")
    assert download(page, "JPEGを保存").read_bytes() == jpeg

    select_format(page, "story")
    page.evaluate('window.cameraPermission = "granted"')
    open_running_camera(page)
    page.get_by_role("button", name="カメラを停止").click()
    assert page.evaluate("window.testCameraStream.getVideoTracks()[0].readyState") == "ended"
    assert video.evaluate("video => video.srcObject === null")
    start.click()

    # When a photo cannot be made, the reason stays long enough to read, and the next try works.
    page.evaluate("""() => {
        const {toBlob} = HTMLCanvasElement.prototype;
        HTMLCanvasElement.prototype.toBlob = function (use) {
            HTMLCanvasElement.prototype.toBlob = toBlob;
            use(null);
        };
    }""")
    page.get_by_role("button", name="撮影する").click()
    advice = page.locator("#camera-advice")
    expect(advice).to_contain_text("画像にできませんでした")
    page.wait_for_timeout(1500)
    expect(advice).to_contain_text("画像にできませんでした")
    expect(advice).not_to_contain_text("画像にできませんでした")

    capture_and_edit(page)
    check_jpeg(download(page, "JPEGを保存"), (1080, 1920))
    assert page.evaluate("window.testCameraStream.getVideoTracks()[0].readyState") == "ended"
    assert not errors, errors
    page.close()


def main():
    args = parse_arguments(__doc__)
    with open_browser(fake_camera=True) as browser:
        check_fallbacks(browser, args.url)
        check_camera_recovery(browser, args.url)
    print("Passed: detection fallbacks, permission recovery, photo picker cancellation and manual capture.")


if __name__ == "__main__":
    main()
