"""Check live framing advice and crop decisions with controlled camera inputs."""
from zipfile import ZipFile

from PIL import Image
from playwright.sync_api import expect

from browser_support import (
    FIXTURES, check_jpeg, choose_composition, load_photo, open_browser, open_camera, open_tool, parse_arguments,
    save_shot, select_format, set_camera_option, start_camera,
)
from composition_camera import keep_controls, open_composition_page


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
    open_camera(page)
    start_camera(page)
    expect(advice).to_contain_text("カメラを少し右に")
    expect(overlay).to_have_attribute("data-label", "人物")
    expect(overlay).to_be_visible()
    outer, inner = frame.bounding_box(), overlay.bounding_box()
    assert inner["x"] + inner["width"] / 2 > outer["x"] + outer["width"] * 0.65
    expect(shutter).to_be_enabled()
    expect(page.locator("#camera-view")).to_have_attribute("aria-modal", "true")
    full = page.locator(".camera-frame").bounding_box()
    controls = page.locator(".camera-controls").bounding_box()
    assert full["width"] >= 389 and full["y"] + full["height"] <= controls["y"], (full, controls)

    # Moving the camera right brings the subject left toward the center, and vice versa.
    centered = {**right, "left": 0.375}
    candidates(centered)
    expect(advice).to_contain_text("中央付近")
    candidates(left)
    expect(advice).to_contain_text("カメラを少し左に")
    candidates(centered)
    expect(advice).to_contain_text("中央付近")
    candidates({**right, "left": 0.41, "top": 0.4, "width": 0.18, "height": 0.2})
    expect(advice).to_contain_text("もう少し近づいて")

    # Several people of about the same size are guided as one group. A passer-by does not count.
    candidates(left, right)
    expect(overlay).to_have_attribute("data-label", "グループ")
    expect(advice).to_contain_text("中央付近")
    outer, inner = frame.bounding_box(), overlay.bounding_box()
    assert inner["width"] > outer["width"] * 0.7, (outer, inner)
    candidates({**left, "left": 0.4}, {**right, "left": 0.7})
    expect(advice).to_contain_text("カメラを少し右に")
    candidates({**left, "left": 0.01}, {**right, "left": 0.35})
    expect(advice).to_contain_text("端の人が切れそう")
    candidates(centered, {**right, "left": 0.9, "width": 0.08, "height": 0.15})
    expect(overlay).to_have_attribute("data-label", "人物")
    expect(advice).to_contain_text("中央付近")

    # Nor does someone as tall as the subject who is mostly outside the picture.
    candidates(centered, {**right, "left": 0.92, "width": 0.08})
    expect(overlay).to_have_attribute("data-label", "人物")
    expect(advice).to_contain_text("中央付近")

    # Turning toward the subject must not push out someone else who is large enough to belong in the picture.
    candidates({**right, "left": 0.65}, {**right, "left": 0.1, "width": 0.12, "height": 0.18, "confidence": 0.6})
    expect(overlay).to_have_attribute("data-label", "人物")
    expect(advice).to_contain_text("撮りたい位置で")

    candidates(left, {**right, "kind": "food"})
    expect(advice).to_contain_text("グリッドを目安に")
    expect(overlay).to_be_hidden()
    expect(shutter).to_be_enabled()
    keep_controls(page)
    page.locator("#subject-mode").get_by_text("料理", exact=True).click()
    expect(advice).to_contain_text("カメラを少し右に")
    expect(overlay).to_have_attribute("data-label", "料理")

    page.evaluate("window.darkFrame = true")
    expect(advice).to_contain_text("光のある方へ")
    expect(overlay).to_be_hidden()
    shutter.click()
    expect(page.locator("#shot-note")).to_contain_text("暗めに写っています")
    jpeg = save_shot(page)
    check_jpeg(jpeg, (1080, 1440))
    with Image.open(jpeg) as image:
        low, high = image.convert("L").getextrema()
        assert 8 <= low <= high <= 24, (low, high)


def check_deliberate_crop(page):
    page.evaluate("""() => {
        window.darkFrame = false;
        window.clippedFrame = true;
        window.testSubjects = [
            {left: 0, top: 0.2, width: 0.3, height: 0.6, kind: "dish", confidence: 0.9},
        ];
    }""")
    open_camera(page)
    start_camera(page)
    expect(page.locator("#camera-advice")).to_contain_text("枠の端にあります")
    expect(page.locator("#editor-view")).to_be_hidden()
    page.get_by_role("button", name="撮影する").click()
    jpeg = save_shot(page)
    check_jpeg(jpeg, (1080, 1440))
    with Image.open(jpeg) as image:
        clipped = image.getpixel((0, image.height // 2))
        background = image.getpixel((image.width - 1, image.height // 2))
        assert clipped[0] > clipped[1] + 60 and abs(background[0] - background[1]) < 25, (clipped, background)
    page.evaluate("window.clippedFrame = false")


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
        open_tool(page, "比べる")
        mark.click()
        select_corners((0.36, 0.23), (0.855, 0.8))
        expect(advice).to_contain_text("枠をずらすと")
        page.get_by_role("button", name="収まる位置へ枠を移す").click()
        expect(advice).to_have_text("指定した範囲はこの投稿の枠に入っています。")
        expect(page.locator("#position")).not_to_have_value("50")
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
        expect(advice).to_have_text("指定した範囲はこの投稿の枠に入っています。")
        open_tool(page, "位置")
        expect(page.get_by_role("slider")).to_be_hidden()


def check_story_capture(page):
    select_format(page, "story")
    page.evaluate("window.darkFrame = false")
    open_camera(page)
    start_camera(page)
    expect(page.locator("#camera-grid")).to_be_visible()
    expect(page.locator("#subject-frame")).to_be_visible()
    frame_width = page.locator(".camera-frame").bounding_box()["width"]
    crop_width = page.locator("#camera-crop").bounding_box()["width"]
    assert abs(frame_width - page.viewport_size["width"]) < 1
    assert abs(crop_width - frame_width) < 1
    page.get_by_role("button", name="撮影する").click()
    jpeg = save_shot(page)
    check_jpeg(jpeg, (1080, 1920))
    with Image.open(jpeg) as image:
        # Ignore the thin border from rounding the video crop to whole pixels in contain mode.
        interior = image.crop((12, 12, image.width - 12, image.height - 12)).getextrema()
        for (low, high), source in zip(interior, (178, 193, 181)):
            assert high - low <= 4 and abs(low - source) <= 10, interior


def check_plush_guides(page):
    select_format(page, "story")
    open_camera(page)
    set_camera_option(page, "自動検出", True)
    detection = page.locator("#detection-option")
    page.evaluate("""() => {
        window.plushScene = true;
        window.testSubjects = [
            {left: 0.1, top: 0.2, width: 0.2, height: 0.3, kind: "person", confidence: 0.95},
        ];
    }""")
    plush = page.locator("#subject-mode").get_by_text("ぬい撮り", exact=True)
    keep_controls(page)
    plush.click()
    assert not detection.evaluate("(option) => option.hidden")
    start_camera(page)
    advice = page.locator("#camera-advice")
    target = page.locator("#composition-target")
    overlay = page.locator("#subject-frame")
    expect(advice).to_contain_text("ぬいの目の高さ")
    expect(target).to_be_visible()
    # A person is not framed as a plush toy, and toys side by side get one frame.
    expect(overlay).to_be_hidden()
    toy = {"left": 0.2, "top": 0.5, "width": 0.2, "height": 0.2, "kind": "plush", "confidence": 0.4}
    page.evaluate("(toys) => { window.testSubjects.push(...toys); }", [toy, {**toy, "left": 0.5}])
    page.wait_for_function("""() => {
        const {left, width} = document.querySelector("#subject-frame").style;
        return Math.abs(parseFloat(left) - 20) < 1 && Math.abs(parseFloat(width) - 50) < 1;
    }""")
    expect(overlay).to_have_attribute("data-label", "ぬい")
    page.evaluate("window.testSubjects = []")
    expect(overlay).to_be_hidden()

    keep_controls(page)
    choose_composition(page, "場所も見せる")
    expect(advice).to_contain_text("景色も入れ")
    assert target.evaluate("(element) => parseFloat(element.style.getPropertyValue('--target-y'))") > 66
    assert not target.evaluate("(element) => element.classList.contains('target-x')")
    picker = page.get_by_role("button", name="ぬいの目印を置く")
    picker.tap(position={"x": 100, "y": 140})
    expect(page.locator("#object-marker")).to_be_visible()
    expect(advice).to_contain_text("景色も入れ")

    keep_controls(page)
    page.locator("#subject-mode").get_by_text("自動", exact=True).click()
    expect(page.locator("#detection-enabled")).to_be_checked()
    keep_controls(page)
    plush.click()
    expect(page.locator("#object-marker")).to_be_hidden()
    expect(page.locator("#composition-intents :checked")).to_have_value("place")
    expect(page.locator("#editor-view")).to_be_hidden()
    page.get_by_role("button", name="撮影する").click()
    jpeg = save_shot(page)
    check_jpeg(jpeg, (1080, 1920))
    with Image.open(jpeg) as image:
        plush_pixel = image.getpixel((260, 1400))
        sign_pixel = image.getpixel((800, 420))
        guide_pixel = image.getpixel((540, 1280))
        assert plush_pixel[0] > plush_pixel[1] + 60, plush_pixel
        assert sign_pixel[2] > sign_pixel[0] + 45, sign_pixel
        assert abs(guide_pixel[0] - 178) < 10 and abs(guide_pixel[1] - 193) < 10, guide_pixel


def main():
    args = parse_arguments(__doc__)
    with open_browser() as browser:
        page = open_composition_page(browser, args.url)
        page.evaluate("window.paintSubjects = true")
        check_live_advice(page)
        page.evaluate("window.paintSubjects = false")
        check_deliberate_crop(page)
        check_crop_advice(page)
        check_story_capture(page)
        check_plush_guides(page)
    print("Passed: full-screen camera, composition, deliberate framing, clean story and plush toy guides.")


if __name__ == "__main__":
    main()
