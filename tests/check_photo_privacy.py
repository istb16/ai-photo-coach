"""Check the static app's photo privacy using synthetic inputs and Chromium."""
import argparse
from io import BytesIO
import os
from pathlib import Path
from urllib.parse import urlsplit
from zipfile import ZipFile

from PIL import Image
from playwright.sync_api import expect, sync_playwright


FIXTURES = Path(__file__).resolve().parents[1] / "docs/verification/ai-photo-coach-iphone15pro-fixtures.zip"
GPS_PHOTO = "06-AIPC-DUMMY-GPS-ORIGINAL.jpg"
PAGE_ASSETS = {
    "/production-host.js", "/guide-still-life.webp",
    "/", "/index.html", "/favicon.png", "/styles.css", "/export-zip.js",
    "/photo-coach.js", "/photo-adjustments.js", "/comparison-card.js", "/editor.js", "/composition.js", "/camera.js",
    "/photo-practice.js", "/carousel-design.js", "/receipt-design.js", "/memory-receipt.js",
}
DETECTOR_ASSETS = {
    "/detector-worker.js", "/models/nanodet-416-int8.onnx",
    "/vendor/onnxruntime/ort.wasm.min.mjs",
    "/vendor/onnxruntime/ort-wasm-simd-threaded.mjs",
    "/vendor/onnxruntime/ort-wasm-simd-threaded.wasm",
}


def load_photo(page, archive, name, mime_type="image/jpeg"):
    page.locator("#photo-input").set_input_files({
        "name": name, "mimeType": mime_type, "buffer": archive.read(name),
    })


def select_format(page, mode):
    choices = page.locator("#output-modes")
    choices.get_by_text("通常の写真" if mode == "original" else "Instagram", exact=True).click()
    if mode != "original":
        choices.get_by_text("ストーリー" if mode == "story" else "投稿", exact=True).click()
    if mode in {"feed", "carousel"}:
        choices.get_by_text("1枚" if mode == "feed" else "複数枚", exact=True).click()


def download(page, label):
    button = page.get_by_role("button", name=label, exact=True)
    expect(button).to_be_enabled()
    with page.expect_download() as outcome:
        button.click()
    return outcome.value.path()


def check_jpeg(source, size):
    with Image.open(source) as photo:
        assert photo.format == "JPEG" and photo.size == size, (photo.format, photo.size)
        assert not photo.getexif(), "Export contains EXIF"
        assert not ({"exif", "xmp", "comment"} & photo.info.keys()), photo.info.keys()


def check_privacy(browser, url):
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    requests = []
    sockets = []
    errors = []
    worker_headers = []
    context.on("request", lambda request: requests.append(request)
               if urlsplit(request.url).scheme in {"http", "https"} else None)
    context.on("response", lambda response: worker_headers.append(response.headers)
               if urlsplit(response.url).path == "/detector-worker.js" else None)
    page = context.new_page()
    page.on("websocket", lambda socket: sockets.append(socket.url))
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script("""
        let offlineFrames = null;
        window.addEventListener("test-offline", () => { offlineFrames = 0; }, { once: true });
        const BrowserWorker = window.Worker;
        window.Worker = class extends BrowserWorker {
            constructor(...args) {
                super(...args);
                this.addEventListener("message", ({data}) => {
                    if (data.type === "result") {
                        document.documentElement.dataset.detectionCompleted = "yes";
                        if (offlineFrames !== null && ++offlineFrames >= 2) {
                            document.documentElement.dataset.offlineDetectionCompleted = "yes";
                        }
                    }
                });
            }
        };
    """)
    assert page.goto(url, wait_until="networkidle").ok
    initial_requests = len(requests)

    disclosure = page.locator(".privacy-note summary")
    explanation = page.locator(".privacy-copy")
    expect(explanation).to_be_hidden()
    disclosure.press("Enter")
    expect(explanation).to_be_visible()
    expect(explanation).to_contain_text("サーバーに送りません")
    expect(explanation).to_contain_text("約14 MB")
    disclosure.press("Enter")
    expect(explanation).to_be_hidden()
    assert len(requests) == initial_requests, requests[initial_requests:]

    with ZipFile(FIXTURES) as archive:
        with Image.open(BytesIO(archive.read(GPS_PHOTO))) as original:
            assert original.getexif().get_ifd(34853), "Fixture has no GPS EXIF"
        load_photo(page, archive, GPS_PHOTO)
        check_jpeg(download(page, "JPEGを保存"), (1080, 1440))
        page.locator("#photo-coach summary").click()
        page.get_by_role("button", name="残す範囲を指定").click()
        area = page.locator("#area-preview")
        bounds = area.bounding_box()
        for fraction in (0.25, 0.75):
            area.click(position={"x": bounds["width"] * fraction, "y": bounds["height"] * fraction})
        page.get_by_role("button", name="最初の一枚にする").click()
        load_photo(page, archive, "01-crop-movable.jpg")
        expect(page.locator("#compare-after")).to_be_visible()
        page.locator("#comparison-card summary").click()
        page.get_by_label("試したこと（任意）").fill("AIPC-PRIVATE-COMPARISON")
        check_jpeg(download(page, "カードを保存"), (1080, 1350))
        page.get_by_role("button", name="輪郭を比べる").click()
        expect(page.locator("#contours-after")).to_be_visible()
        page.locator("#photo-adjustments summary").click()
        page.locator("#brightness").press("End")
        check_jpeg(download(page, "JPEGを保存"), (1080, 1440))
        page.get_by_role("button", name="比較を終える").click()
        expect(page.locator("#compare-photos")).to_be_hidden()
        select_format(page, "story")
        page.get_by_label("ひとこと（任意）").fill("AIPC-PRIVATE-STORY")
        check_jpeg(download(page, "JPEGを保存"), (1080, 1920))
        select_format(page, "carousel")
        load_photo(page, archive, GPS_PHOTO)
        expect(page.locator("#carousel-count")).to_contain_text("2 / 4枚")
        page.get_by_role("button", name="ZIPを準備").click()
        with ZipFile(download(page, "ZIPを保存")) as result:
            assert result.namelist() == ["01.jpg", "02.jpg"]
            for name in result.namelist():
                check_jpeg(BytesIO(result.read(name)), (1080, 1440))
        select_format(page, "story")
        assert len(requests) == initial_requests, [r.url for r in requests[initial_requests:]]

    page.get_by_role("button", name="カメラで撮る").click()
    page.get_by_role("button", name="カメラを開始").click()
    expect(page.locator("#detection-status")).to_contain_text("端末内で検出", timeout=50000)
    frames = page.locator("html")
    expect(frames).to_have_attribute("data-detection-completed", "yes")
    loaded_requests = len(requests)
    context.set_offline(True)
    page.evaluate('() => window.dispatchEvent(new Event("test-offline"))')
    expect(frames).to_have_attribute("data-offline-detection-completed", "yes")
    page.get_by_role("button", name="撮影する").click()
    check_jpeg(download(page, "JPEGを保存"), (1080, 1920))
    assert len(requests) == loaded_requests, [r.url for r in requests[loaded_requests:]]

    origin = urlsplit(url).netloc
    loaded_assets = set()
    for request in requests:
        target = urlsplit(request.url)
        assert request.method == "GET" and request.post_data is None, request.method
        assert target.netloc == origin and not target.query, request.url
        assert target.path in PAGE_ASSETS | DETECTOR_ASSETS, request.url
        loaded_assets.add(target.path)
    assert DETECTOR_ASSETS <= loaded_assets, DETECTOR_ASSETS - loaded_assets
    assert worker_headers, "No detector worker response"
    policy = worker_headers[-1].get("content-security-policy", "")
    directives = {directive.strip() for directive in policy.split(";")}
    assert {"default-src 'none'", "connect-src 'self'"} <= directives, policy
    assert not errors and not sockets, (errors, sockets)
    context.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", nargs="?", default="http://127.0.0.1:3000/")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            executable_path=os.environ.get("CHROMIUM_PATH"),
            args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
        )
        check_privacy(browser, args.url)
        browser.close()
    print("Passed: same-origin asset GETs only, clean JPEGs, offline inference and manual capture.")


if __name__ == "__main__":
    main()
