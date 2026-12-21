"""Check live framing advice and crop decisions with controlled camera inputs."""
import argparse
import os
from zipfile import ZipFile

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from check_photo_privacy import FIXTURES, check_jpeg, download, load_photo


def check_live_advice(page):
    advice = page.locator("#camera-advice")
    frame = page.locator("#camera-crop")
    overlay = page.locator("#subject-frame")
    shutter = page.get_by_role("button", name="撮影する")

    def candidates(*subjects):
        page.evaluate("(subjects) => { window.testSubjects = subjects; }", subjects)

    right = {"left": 0.63, "top": 0.32, "width": 0.25, "height": 0.36, "kind": "person", "confidence": 0.95}
    left = {**right, "left": 0.12}
    candidates(right)
    page.get_by_role("button", name="カメラで撮る").click()
    page.get_by_role("button", name="カメラを開始").click()
    expect(advice).to_contain_text("カメラを少し右に")
    expect(overlay).to_have_attribute("data-label", "人物")
    expect(overlay).to_be_visible()
    outer, inner = frame.bounding_box(), overlay.bounding_box()
    assert inner["x"] + inner["width"] / 2 > outer["x"] + outer["width"] * 0.65
    expect(shutter).to_be_enabled()
    expect(page.locator("#camera-view")).to_have_attribute("aria-modal", "true")
    full = page.locator(".camera-frame").bounding_box()
    assert full["width"] >= 389 and full["height"] >= 843, full

    candidates(left)
    expect(advice).to_contain_text("カメラを少し左に")
    candidates({**right, "left": 0.41, "top": 0.4, "width": 0.18, "height": 0.2})
    expect(advice).to_contain_text("もう少し近づいて")
    candidates({**right, "left": 0.375})
    expect(advice).to_contain_text("中央付近")

    candidates(left, {**right, "kind": "food"})
    expect(advice).to_contain_text("主役の候補を絞れません")
    expect(overlay).to_be_hidden()
    expect(shutter).to_be_enabled()
    page.get_by_text("料理", exact=True).click()
    expect(advice).to_contain_text("カメラを少し右に")
    expect(overlay).to_have_attribute("data-label", "料理")

    page.evaluate("window.darkFrame = true")
    expect(advice).to_contain_text("画面が暗めです")
    expect(overlay).to_be_hidden()
    shutter.click()
    expect(page.locator("#editor-view")).to_be_visible()
    check_jpeg(download(page, "JPEGを保存"), (1080, 1440))


def check_crop_advice(page):
    picker = page.locator("#area-preview")
    advice = page.locator("#framing-advice")
    mark = page.get_by_role("button", name="残す範囲を指定")
    clear = page.get_by_role("button", name="範囲の指定を解除")

    def select_corners(first, second):
        bounds = picker.bounding_box()
        for x, y in (first, second):
            picker.tap(position={"x": bounds["width"] * x, "y": bounds["height"] * y})

    with ZipFile(FIXTURES) as images:
        load_photo(page, images, "01-crop-movable.jpg")
        expect(page.get_by_role("button", name="JPEGを保存")).to_be_enabled()
        page.locator("#photo-coach summary").click()
        mark.click()
        select_corners((0.36, 0.23), (0.855, 0.8))
        expect(advice).to_contain_text("枠をずらすと")
        page.get_by_role("button", name="収まる位置へ枠を移す").click()
        expect(advice).to_have_text("指定した範囲はこの投稿枠に入っています。")
        expect(page.get_by_role("slider")).not_to_have_value("50")
        clear.click()
        expect(clear).to_be_hidden()

        picker.press("Enter")
        expect(advice).to_contain_text("反対側の角")
        picker.press("ArrowLeft")
        picker.press("ArrowUp")
        picker.press("Enter")
        expect(clear).to_be_visible()
        clear.click()
        expect(advice).to_be_hidden()

        load_photo(page, images, "02-crop-needs-padding.jpg")
        expect(page.get_by_role("button", name="JPEGを保存")).to_be_enabled()
        mark.click()
        select_corners((0.16, 0.22), (0.86, 0.8))
        expect(advice).to_contain_text("余白を足せます")
        page.get_by_role("button", name="余白を足して全体を残す").click()
        expect(advice).to_have_text("指定した範囲はこの投稿枠に入っています。")
        expect(page.get_by_role("slider")).to_be_hidden()


def check_story_capture(page):
    modes = page.locator("#output-modes")
    modes.get_by_text("ストーリー", exact=True).click()
    page.evaluate("window.darkFrame = false")
    page.get_by_role("button", name="カメラで撮る").click()
    page.get_by_role("button", name="カメラを開始").click()
    expect(page.locator("#camera-grid")).to_be_visible()
    expect(page.locator("#subject-frame")).to_be_visible()
    page.get_by_role("button", name="撮影する").click()
    jpeg = download(page, "JPEGを保存")
    check_jpeg(jpeg, (1080, 1920))
    with Image.open(jpeg) as image:
        # Ignore the thin border from rounding the video crop to whole pixels in contain mode.
        interior = image.crop((12, 12, image.width - 12, image.height - 12)).getextrema()
        for (low, high), source in zip(interior, (178, 193, 181)):
            assert high - low <= 4 and abs(low - source) <= 10, interior


def check_landscape_capture(browser, url):
    page = browser.new_page(viewport={"width": 844, "height": 390}, is_mobile=True, has_touch=True)
    page.add_init_script("""
        navigator.mediaDevices.getUserMedia = async ({video}) => {
            window.requestedVideoWidth = video.width.ideal;
            const canvas = document.createElement("canvas");
            canvas.width = 2560;
            canvas.height = 1440;
            const ctx = canvas.getContext("2d");
            const draw = () => {
                ctx.fillStyle = "#103030";
                ctx.fillRect(0, 0, 1280, 1440);
                ctx.fillStyle = "#a09140";
                ctx.fillRect(1280, 0, 1280, 1440);
            };
            draw();
            const stream = canvas.captureStream(15);
            const timer = setInterval(() => {
                if (stream.getVideoTracks()[0].readyState === "ended") clearInterval(timer);
                else draw();
            }, 70);
            return stream;
        };
    """)
    assert page.goto(url).ok
    page.get_by_role("button", name="カメラで撮る").click()
    page.get_by_role("button", name="通常の写真に切り替える").click()
    page.locator("#detection-enabled").uncheck()
    page.get_by_role("button", name="カメラを開始").click()
    expect(page.locator("#camera-capture-size")).to_have_text("2560 × 1440 px")
    expect(page.locator("#camera-view")).to_have_attribute("aria-modal", "true")
    assert page.evaluate("window.requestedVideoWidth") == 3840
    page.get_by_role("button", name="撮影する").click()
    expect(page.locator("#output-size")).to_have_text("JPEG · 2560 × 1440 px")
    jpeg = download(page, "JPEGを保存")
    check_jpeg(jpeg, (2560, 1440))
    with Image.open(jpeg) as image:
        assert image.getpixel((10, 10))[0] < 25
        assert image.getpixel((2550, 1430))[0] > 150
    modes = page.locator("#output-modes")
    modes.get_by_text("フィード", exact=True).click()
    check_jpeg(download(page, "JPEGを保存"), (1080, 1440))
    modes.get_by_text("通常の写真", exact=True).click()
    restored = download(page, "JPEGを保存")
    assert restored.read_bytes() == jpeg.read_bytes()
    page.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", nargs="?", default="http://127.0.0.1:3000/")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        page.add_init_script("""
            window.darkFrame = false;
            window.testSubjects = [];
            navigator.mediaDevices.getUserMedia = async () => {
                const canvas = document.createElement("canvas");
                canvas.width = 800;
                canvas.height = 600;
                const ctx = canvas.getContext("2d");
                const draw = () => {
                    ctx.fillStyle = window.darkFrame ? "#101010" : "#b2c1b5";
                    ctx.fillRect(0, 0, canvas.width, canvas.height);
                };
                draw();
                const stream = canvas.captureStream(30);
                const timer = setInterval(() => {
                    if (stream.getVideoTracks()[0].readyState === "ended") clearInterval(timer);
                    else draw();
                }, 35);
                return stream;
            };
            // The app still runs the real guidance logic. Only detector results are simulated.
            window.Worker = class extends EventTarget {
                postMessage({type}) {
                    const data = type === "init" ? {type: "ready"}
                        : {type: "result", subjects: window.testSubjects};
                    queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", {data})));
                }
                terminate() {}
            };
        """)
        assert page.goto(args.url).ok
        check_live_advice(page)
        check_crop_advice(page)
        check_story_capture(page)
        check_landscape_capture(browser, args.url)
        browser.close()
    print("Passed: full-screen camera, composition, clean story and full-resolution landscape capture.")


if __name__ == "__main__":
    main()
