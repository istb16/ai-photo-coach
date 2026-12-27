"""Check that night mode merges a noisy burst, keeps moving subjects single and falls back safely."""
from PIL import Image, ImageStat
from playwright.sync_api import expect

from browser_support import (
    PHONE, open_browser, open_camera, parse_arguments, record_errors, save_shot, select_format, set_camera_option,
)


# A dark room with grain, slight camera shake and one bright square that crosses the picture.
CAMERA = """
    window.cameraSize = [1280, 960];
    navigator.mediaDevices.getUserMedia = async () => {
        const [width, height] = window.cameraSize;
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const drawing = canvas.getContext("2d");
        const grain = document.createElement("canvas");
        grain.width = grain.height = 512;
        const pixels = new ImageData(512, 512);
        for (let i = 0; i < pixels.data.length; i += 4) {
            const level = Math.random() * 255;
            pixels.data.set([level, level, level, 60], i);
        }
        grain.getContext("2d").putImageData(pixels, 0, 0);
        const stream = canvas.captureStream(20);
        const [track] = stream.getVideoTracks();
        let step = 0;
        const paint = () => {
            if (track.readyState !== "live") return;
            step += 1;
            const shake = [Math.sin(step) * 4, Math.cos(step * 1.7) * 3];
            drawing.setTransform(1, 0, 0, 1, 0, 0);
            drawing.fillStyle = "#30343c";
            drawing.fillRect(0, 0, width, height);
            drawing.translate(...shake);
            drawing.fillStyle = "#5a5148";
            for (let x = 60; x < width; x += 160) drawing.fillRect(x, height * 0.1, 50, height * 0.2);
            for (let y = 60; y < height; y += 160) drawing.fillRect(width * 0.2, y, width * 0.1, 40);
            drawing.fillStyle = "#f0e0c0";
            drawing.fillRect(width * 0.35 + step * 12 % (width * 0.2), height * 0.75, 60, 60);
            drawing.setTransform(1, 0, 0, 1, 0, 0);
            const [x, y] = [0, 0].map(() => Math.floor(Math.random() * 512));
            for (let j = -y; j < height; j += 512) for (let i = -x; i < width; i += 512) drawing.drawImage(grain, i, j);
            setTimeout(paint, 50);
        };
        paint();
        return stream;
    };
    // Detection has its own checks. Keep the real worker for merging.
    const BrowserWorker = window.Worker;
    window.Worker = function (url, options) {
        if (window.breakMerge && url === "night-worker.js") return new BrowserWorker("missing-worker.js");
        window.mergeWorkers = (window.mergeWorkers ?? 0) + (url === "night-worker.js");
        return new BrowserWorker(url, options);
    };
"""


def take(page):
    expect(page.locator("#shutter")).to_be_enabled()
    page.get_by_role("button", name="撮影する").click()
    expect(page.get_by_role("dialog", name="撮った写真")).to_be_visible(timeout=30000)
    with Image.open(save_shot(page)) as photo:
        photo = photo.convert("L")
    page.get_by_role("button", name="撮った写真の確認に戻る").click()
    page.get_by_role("button", name="撮り直す").click()
    return photo


def grain(photo):
    width, height = photo.size
    area = photo.crop((int(width * 0.6), int(height * 0.45), int(width * 0.9), int(height * 0.65)))
    return ImageStat.Stat(area).stddev[0]


def bright_width(photo):
    """Count the columns that contain the bright moving square, also as a faint ghost."""
    width, height = photo.size
    row = photo.crop((int(width * 0.32), int(height * 0.775), int(width * 0.68), int(height * 0.79)))
    columns = row.resize((row.width, 1), Image.Resampling.BOX)
    return sum(level > 95 for level in columns.tobytes())


def check_shutter_state(page):
    """What happens while the frames merge must not change the photo or cover the editor."""
    set_camera_option(page, "明るさ調整", True)
    page.evaluate("showCameraControls()")
    page.locator("#exposure").fill("1")
    expected = brightness(take(page))
    expect(page.locator("#shutter")).to_be_enabled()
    page.evaluate("showCameraControls()")
    expect(page.locator("#camera-advice")).to_have_css("opacity", "0")
    readable = page.evaluate("""() => new Promise((resolve) => {
        const advice = document.querySelector("#camera-advice");
        const look = () => {
            if (!advice.textContent.includes("そのまま動かさないでください。")) resolve(false);
            else if (getComputedStyle(advice).opacity > 0.9) resolve(true);
            else requestAnimationFrame(look);
        };
        document.querySelector("#shutter").click();
        look();
    })""")
    assert readable, "The request to hold still must be visible during the burst"
    expect(page.locator("#camera-settings-open")).to_be_disabled()
    page.locator("#exposure").evaluate("""slider => {
        slider.value = "-2";
        slider.dispatchEvent(new Event("input", {bubbles: true}));
    }""")
    expect(page.get_by_role("dialog", name="撮った写真")).to_be_visible(timeout=30000)
    with Image.open(save_shot(page)) as photo:
        changed = brightness(photo.convert("L"))
    assert abs(changed - expected) < 5, (expected, changed)
    page.get_by_role("button", name="撮った写真の確認に戻る").click()
    page.get_by_role("button", name="撮り直す").click()
    set_camera_option(page, "明るさ調整", False)


def brightness(photo):
    return ImageStat.Stat(photo).mean[0]


def main():
    args = parse_arguments(__doc__)
    with open_browser() as browser:
        page = browser.new_context(**PHONE).new_page()
        page.add_init_script(CAMERA)
        errors = record_errors(page)
        assert page.goto(args.url).ok
        select_format(page, "original")
        open_camera(page)
        set_camera_option(page, "自動検出", False)
        page.get_by_role("button", name="カメラを開始").click()
        single = take(page)
        assert page.evaluate("window.mergeWorkers ?? 0") == 0, "Night mode must start off"

        set_camera_option(page, "ナイトモード", True)
        page.evaluate("hideCameraControls()")
        expect(page.locator("#camera-active-tools")).to_have_text("ナイトモード")
        merged = take(page)
        assert merged.size == single.size == (1280, 960), (merged.size, single.size)
        assert grain(merged) < grain(single) * 0.55, (grain(single), grain(merged))
        assert abs(bright_width(merged) - bright_width(single)) <= 6, (bright_width(single), bright_width(merged))

        check_shutter_state(page)

        # One ordinary frame is saved when merging is not possible.
        page.evaluate("window.breakMerge = true")
        fallback = take(page)
        assert fallback.size == single.size and grain(fallback) > grain(single) * 0.8, grain(fallback)
        page.evaluate("window.breakMerge = false")

        # Stopping the camera during a burst drops that photo, and the next one still works.
        expect(page.locator("#shutter")).to_be_enabled()
        page.get_by_role("button", name="撮影する").click()
        page.get_by_role("button", name="カメラを停止").click()
        expect(page.locator("#camera-advice")).to_contain_text("カメラを停止しました。")
        page.wait_for_timeout(1500)
        expect(page.get_by_role("dialog", name="撮った写真")).to_be_hidden()

        # Large camera frames are reduced to the night limit, and the label says so.
        page.evaluate("window.cameraSize = [2560, 1440]")
        page.get_by_role("button", name="カメラを開始").click()
        expect(page.locator("#camera-capture-size")).to_have_text("1920 × 1080 px")
        assert take(page).size == (1920, 1080)
        set_camera_option(page, "ナイトモード", False)
        expect(page.locator("#camera-capture-size")).to_have_text("2560 × 1440 px")
        assert not errors, errors
    print("Passed: night mode grain, moving subject, brightness, progress, fallback, stopping and photo size.")


if __name__ == "__main__":
    main()
