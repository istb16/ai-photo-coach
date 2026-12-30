"""Check the static app's photo privacy using synthetic inputs and Chromium."""
from io import BytesIO
from urllib.parse import urlsplit
from zipfile import ZipFile

from PIL import Image
from playwright.sync_api import expect

from browser_support import (
    FIXTURES, GPS_PHOTO, PHONE, check_jpeg, download, load_photo, open_browser, open_camera, open_tool,
    parse_arguments, record_errors, save_shot, select_format,
)


PAGE_ASSETS = {
    "/", "/index.html", "/favicon.png", "/styles.css", "/guide-still-life.webp", "/production-host.js",
    "/language.js", "/camera-return.js", "/messages-en.js", "/ui-tools.js", "/image-tools.js", "/output-files.js", "/export-zip.js", "/photo-reader.js", "/app-views.js",
    "/saved-choices.js", "/camera-settings.js",
    "/splash.css", "/splash.webp", "/vendor/shippori-mincho/shippori-mincho-splash.woff2",
    "/vendor/noto-sans-jp/noto-sans-jp-ui.css", "/vendor/noto-sans-jp/noto-sans-jp-ui.woff2",
    "/framing-area.js", "/photo-comparison.js", "/photo-look.js", "/background-outline.js", "/photo-finder.js", "/photo-drawing.js", "/look-tools.js", "/face-finder.js", "/face-retouch.js", "/photo-detail.js", "/photo-adjustments.js", "/face-tools.js", "/background-blur.js", "/background-tools.js", "/detail-tools.js", "/comparison-card.js", "/carousel-design.js",
    "/picture-measure.js", "/photo-measure.js", "/photo-suggestions.js", "/photo-subjects.js", "/photo-check.js", "/photo-advice.js", "/shot-review.js",
    "/carousel.js", "/output-format.js", "/output-picture.js", "/photo-start.js", "/editor.js",
    "/composition.js", "/subject-choice.js", "/person-advice.js", "/subject-detector.js", "/night-photo.js",
    "/camera-messages.js", "/camera-suggestions.js", "/camera-advisor.js", "/camera-motion.js",
    "/camera-tools.js", "/camera-level.js", "/camera-view.js", "/camera-stream.js",
    "/camera-subject.js", "/camera-guidance.js", "/camera-capture.js", "/camera.js",
    "/photo-practice.js", "/receipt-design.js", "/memory-receipt.js",
}
DETECTOR_ASSETS = {
    "/detector-worker.js", "/blur-model.js", "/boxes.js", "/model-session.js", "/object-model.js", "/face-model.js", "/face-points.js", "/outline-model.js", "/outline-comparison.js", "/plush-finder.js",
    "/models/nanodet-plus-416.e15efa1c.onnx",
    "/models/u2netp-160.919dd292.onnx",
    "/vendor/onnxruntime/1.31.1/ort.wasm.min.isolated.mjs",
    "/vendor/onnxruntime/1.31.1/ort-wasm-simd-threaded.isolated.mjs",
    "/vendor/onnxruntime/1.31.1/ort-wasm-simd-threaded.1.bin",
    "/vendor/onnxruntime/1.31.1/ort-wasm-simd-threaded.2.bin",
    "/vendor/onnxruntime/1.31.1/ort-wasm-simd-threaded.3.bin",
}

# The browser's test camera never shows a person, which the face model needs, or a dark photo, which the blur model needs.
PERSON_ASSETS = {"/models/yunet-2026may.ebafce4e.onnx"}
DARK_ASSETS = {"/models/blur.0833b340.onnx"}


def check_privacy(browser, url):
    context = browser.new_context(**PHONE)
    requests = []
    sockets = []
    worker_headers = []
    context.on("request", lambda request: requests.append(request)
               if urlsplit(request.url).scheme in {"http", "https"} else None)
    context.on("response", lambda response: worker_headers.append(response.headers)
               if urlsplit(response.url).path == "/detector-worker.js" else None)
    page = context.new_page()
    page.on("websocket", lambda socket: sockets.append(socket.url))
    errors = record_errors(page)
    page.add_init_script("""
        let offlineFrames = null;
        window.addEventListener("test-offline", () => { offlineFrames = 0; }, { once: true });
        const BrowserWorker = window.Worker;
        window.Worker = class extends BrowserWorker {
            constructor(...args) {
                super(...args);
                this.addEventListener("message", ({data}) => {
                    if (data.type === "result") {
                        // Undefined until the outline model has loaded, which the test camera's plain picture asks for.
                        if (data.outline !== undefined) document.documentElement.dataset.detectionCompleted = "yes";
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
    expect(page.locator(".start-privacy")).to_contain_text("約20 MB")

    disclosure = page.locator(".privacy-note summary")
    explanation = page.locator(".privacy-copy")
    expect(explanation).to_be_hidden()
    disclosure.press("Enter")
    expect(explanation).to_be_visible()
    expect(explanation).to_contain_text("サーバーに送りません")
    expect(explanation).to_contain_text("約20 MB")
    disclosure.press("Enter")
    expect(explanation).to_be_hidden()
    assert len(requests) == initial_requests, requests[initial_requests:]

    with ZipFile(FIXTURES) as archive:
        with Image.open(BytesIO(archive.read(GPS_PHOTO))) as original:
            assert original.getexif().get_ifd(34853), "Fixture has no GPS EXIF"
        load_photo(page, archive, GPS_PHOTO)
        check_jpeg(download(page, "JPEGを保存"), (1080, 1440))
        open_tool(page, "比べる")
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
        open_tool(page, "補正")
        page.locator("#brightness").press("End")
        check_jpeg(download(page, "JPEGを保存"), (1080, 1440))
        open_tool(page, "比べる")
        page.get_by_role("button", name="比較を終える").click()
        expect(page.locator("#compare-photos")).to_be_hidden()
        select_format(page, "story")
        open_tool(page, "位置")
        page.get_by_label("テキスト（任意）", exact=True).fill("AIPC-PRIVATE-STORY")
        check_jpeg(download(page, "JPEGを保存"), (1080, 1920))
        select_format(page, "carousel")
        load_photo(page, archive, GPS_PHOTO)
        expect(page.locator("#carousel-count")).to_contain_text("2 / 4枚")
        open_tool(page, "写真")
        page.get_by_role("button", name="ZIPを準備").click()
        with ZipFile(download(page, "ZIPを保存")) as result:
            assert result.namelist() == ["01.jpg", "02.jpg"]
            for name in result.namelist():
                check_jpeg(BytesIO(result.read(name)), (1080, 1440))
        select_format(page, "story")
        assert len(requests) == initial_requests, [r.url for r in requests[initial_requests:]]

    open_camera(page)
    page.get_by_role("button", name="カメラを開始").click()
    expect(page.locator("#detection-status")).to_contain_text("端末内で検出", timeout=50000)
    frames = page.locator("html")
    expect(frames).to_have_attribute("data-detection-completed", "yes", timeout=30000)
    loaded_requests = len(requests)
    context.set_offline(True)
    page.evaluate('() => window.dispatchEvent(new Event("test-offline"))')
    expect(frames).to_have_attribute("data-offline-detection-completed", "yes")
    page.get_by_role("button", name="撮影する").click()
    check_jpeg(save_shot(page), (1080, 1920))
    assert len(requests) == loaded_requests, [r.url for r in requests[loaded_requests:]]

    origin = urlsplit(url).netloc
    loaded_assets = set()
    for request in requests:
        target = urlsplit(request.url)
        assert request.method == "GET" and request.post_data is None, request.method
        assert target.netloc == origin and not target.query, request.url
        assert target.path in PAGE_ASSETS | DETECTOR_ASSETS | PERSON_ASSETS | DARK_ASSETS, request.url
        loaded_assets.add(target.path)
    assert DETECTOR_ASSETS <= loaded_assets, DETECTOR_ASSETS - loaded_assets
    assert worker_headers, "No detector worker response"
    policy = worker_headers[-1].get("content-security-policy", "")
    directives = {directive.strip() for directive in policy.split(";")}
    assert {"default-src 'none'", "connect-src 'self'"} <= directives, policy
    assert not errors and not sockets, (errors, sockets)
    context.close()


def main():
    args = parse_arguments(__doc__)
    with open_browser(fake_camera=True) as browser:
        check_privacy(browser, args.url)
    print("Passed: same-origin asset GETs only, clean JPEGs, offline inference and manual capture.")


if __name__ == "__main__":
    main()
