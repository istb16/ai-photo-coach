"""Check the landscape guides and full-resolution capture, on a phone held sideways and on a computer."""
from PIL import Image
from playwright.sync_api import expect

from browser_support import (
    canvas_camera, check_jpeg, choose_composition, download, open_browser, open_camera, parse_arguments, save_shot,
    select_format, start_camera,
)
from composition_camera import keep_controls


def check_landscape_capture(browser, url, mobile=True):
    width, height = (844, 390) if mobile else (1200, 820)
    page = browser.new_page(viewport={"width": width, "height": height}, is_mobile=mobile, has_touch=mobile)
    page.add_init_script(canvas_camera(2560, 1440, """
        drawing.fillStyle = "#6688a0";
        drawing.fillRect(0, 0, 2560, 1440);
        drawing.fillStyle = "#54552f";
        drawing.beginPath();
        drawing.moveTo(0, 890);
        if (window.scene === "slope") drawing.lineTo(2560, 400);
        else if (window.scene === "ridge") {
            drawing.lineTo(640, 500);
            drawing.lineTo(1280, 800);
            drawing.lineTo(1920, 470);
            drawing.lineTo(2560, 800);
        } else drawing.lineTo(2560, 890);
        drawing.lineTo(2560, 1440);
        drawing.lineTo(0, 1440);
        drawing.fill();
        if (!window.scene) {
            drawing.fillStyle = "#af4e2a";
            drawing.fillRect(2250, 920, 310, 520);
        }
    """, interval=70))
    assert page.goto(url).ok
    open_camera(page)
    select_format(page, "original")
    keep_controls(page)
    page.locator("#subject-mode").get_by_text("風景", exact=True).click()
    worker_requests = []
    page.on("request", lambda request: worker_requests.append(request.url)
            if request.url.endswith("/detector-worker.js") else None)
    start_camera(page)
    expect(page.locator("#camera-capture-size")).to_have_text("2560 × 1440 px")
    if not mobile:
        open_camera(page)
        box = page.locator(".camera-frame").bounding_box()
        assert abs(box["width"] / box["height"] - 16 / 9) < 0.01, box
    boundary = page.locator("#landscape-line")
    expect(boundary).to_be_visible()
    assert not worker_requests
    expect(page.locator("#camera-advice")).to_contain_text("空を広く")
    keep_controls(page)
    choose_composition(page, "地上を広く")
    expect(page.locator("#camera-advice")).to_contain_text("地上を広く")
    keep_controls(page)
    choose_composition(page, "水面の反射")
    expect(page.locator("#camera-advice")).to_contain_text("水面の境目")
    # A new choice hides the line for a moment. Only a line that was there shows that the scene took it away, and only
    # one that came back shows that the camera is past that scene when the photo is taken.
    expect(boundary).to_be_visible()
    for scene in ("slope", "ridge"):
        page.evaluate("(scene) => { window.scene = scene; }", scene)
        expect(boundary).to_be_hidden()
        expect(page.locator("#camera-advice")).to_contain_text("水面の境目")
        page.evaluate("window.scene = null")
        expect(boundary).to_be_visible()
    expect(page.locator("#camera-capture-size")).to_have_text("2560 × 1440 px")
    if mobile:
        expect(page.locator("#camera-view")).to_have_attribute("aria-modal", "true")
    assert page.evaluate("[window.requestedVideo.width.ideal, window.requestedVideo.height.ideal]") == [4032, 3024]
    page.get_by_role("button", name="撮影する").click()
    expect(page.locator("#output-size")).to_have_text("JPEG · 2560 × 1440 px")
    jpeg = save_shot(page)
    check_jpeg(jpeg, (2560, 1440))
    with Image.open(jpeg) as image:
        assert abs(image.getpixel((10, 10))[0] - 102) < 10
        assert abs(image.getpixel((2550, 1430))[0] - 175) < 10
        assert abs(image.getpixel((1200, 720))[0] - 102) < 10
    select_format(page, "feed")
    check_jpeg(download(page, "JPEGを保存"), (1080, 1440))
    select_format(page, "original")
    restored = download(page, "JPEGを保存")
    assert restored.read_bytes() == jpeg.read_bytes()
    page.close()


def main():
    args = parse_arguments(__doc__)
    with open_browser() as browser:
        check_landscape_capture(browser, args.url)
        check_landscape_capture(browser, args.url, mobile=False)
    print("Passed: landscape guides and full-resolution landscape capture.")


if __name__ == "__main__":
    main()
