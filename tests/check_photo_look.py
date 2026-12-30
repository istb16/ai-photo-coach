"""Verify the automatic finish and the HDR look: tone, color, subjects, strength, reset and exports."""
from io import BytesIO
from zipfile import ZipFile

from PIL import Image, ImageDraw, ImageStat
from playwright.sync_api import expect

from browser_support import (
    PHONE, check_jpeg, download, open_browser, open_tool, parse_arguments, record_errors, select_format, simulated_detector,
)

CHECKING = "写っているものを調べています"
READY = "写真に合わせて整えました"


def upload(image, name="photo.png"):
    with BytesIO() as stream:
        image.save(stream, "PNG")
        return {"name": name, "mimeType": "image/png", "buffer": stream.getvalue()}


def dim_room(size=(480, 640)):
    """A dull, dark picture: a gradient from 20 to 110, a brown box and a gray one."""
    image = Image.new("RGB", size)
    draw = ImageDraw.Draw(image)
    for y in range(size[1]):
        value = 20 + 90 * y // size[1]
        draw.line((0, y, size[0], y), fill=(value, value, value))
    draw.rectangle((120, 200, 240, 440), fill=(96, 62, 44))
    draw.rectangle((280, 200, 400, 440), fill=(150, 150, 150))
    return image


def lamp_light(size=(480, 640)):
    """White plates under a warm lamp."""
    image = Image.new("RGB", size, (92, 56, 30))
    draw = ImageDraw.Draw(image)
    draw.ellipse((60, 140, 420, 500), fill=(232, 186, 128))
    draw.ellipse((160, 240, 320, 400), fill=(120, 60, 24))
    return image


def finish(page, name):
    page.locator("#looks").get_by_text(name, exact=True).click()


def saved(page):
    with Image.open(download(page, "JPEGを保存")) as photo:
        return photo.convert("RGB")


def mean(image, box=None):
    return ImageStat.Stat(image.crop(box) if box else image).mean


def choose(page, image):
    page.locator("#photo-input").set_input_files(upload(image))
    expect(page.locator("#save")).to_be_enabled()
    open_tool(page, "補正")


def open_page(browser, url, found="{}", delay=0):
    page = browser.new_page(**PHONE)
    page.add_init_script(simulated_detector("{frame: () => (%s)}" % found) + f"window.detectorDelay = {delay};")
    errors = record_errors(page)
    assert page.goto(url).ok
    page.keyboard.press("Escape")
    return page, errors


def check_looks(browser, url):
    page, errors = open_page(browser, url)
    choose(page, dim_room())
    expect(page.locator("#look-status")).to_contain_text("約20 MB")
    expect(page.locator("#look-strength")).to_be_hidden()
    original_file = download(page, "JPEGを保存").read_bytes()
    original = saved(page)

    finish(page, "おまかせ補正")
    expect(page.locator("#look-strength")).to_be_visible()
    expect(page.locator("#look-status")).to_contain_text(READY)
    auto = saved(page)
    assert mean(auto)[1] > mean(original)[1] + 20, (mean(auto), mean(original))
    # Gray stays gray, and the darkest part stays dark.
    red, _, blue = mean(auto, (640, 460, 890, 980))
    assert abs(red - blue) < 5, (red, blue)
    assert mean(auto, (0, 0, 1080, 20))[1] < 60

    finish(page, "HDR風")
    hdr = saved(page)
    shadows = (0, 200, 200, 400)
    assert mean(hdr, shadows)[1] > mean(auto, shadows)[1] + 3, (mean(hdr, shadows), mean(auto, shadows))

    # The strength runs from the original to the full look.
    strength = page.locator("#look-amount")
    strength.focus()
    strength.press("Home")
    expect(page.locator("#look-value")).to_have_text("0%")
    assert download(page, "JPEGを保存").read_bytes() == original_file
    for _ in range(10):
        strength.press("ArrowRight")
    expect(page.locator("#look-value")).to_have_text("50%")
    assert mean(original)[1] < mean(saved(page))[1] < mean(hdr)[1]

    # Brightness and level still work on top, and the original comes back exactly.
    before = mean(saved(page))[1]
    page.locator("#brightness").press("End")
    assert mean(saved(page))[1] > before + 20
    page.get_by_role("button", name="明るさを元に戻す").click()
    finish(page, "元のまま")
    expect(page.locator("#look-strength")).to_be_hidden()
    assert download(page, "JPEGを保存").read_bytes() == original_file

    # The margin around the photo keeps its color.
    finish(page, "HDR風")
    select_format(page, "story")
    path = download(page, "JPEGを保存")
    check_jpeg(path, (1080, 1920))
    with Image.open(path) as story:
        assert all(abs(a - b) <= 3 for a, b in zip(story.getpixel((540, 60)), (244, 239, 229))), story.getpixel((540, 60))

    # A new photo starts as it is.
    choose(page, lamp_light())
    expect(page.locator('#looks input[value="none"]')).to_be_checked()
    assert not errors, errors
    page.close()


def check_steady_size(browser, url):
    """The picture keeps its size on the screen and in the file, whatever is chosen."""
    page, _ = open_page(browser, url)
    stage = page.locator(".stage")

    def check_saved(size):
        # Chromium can take several seconds to write a JPEG while nothing on the screen changes.
        expect(page.locator("#save")).to_be_enabled(timeout=20_000)
        check_jpeg(download(page, "JPEGを保存"), size)

    choose(page, dim_room())
    for width, height in ((320, 568), (390, 664), (390, 844), (844, 390)):
        page.set_viewport_size({"width": width, "height": height})
        select_format(page, "feed")
        open_tool(page, "補正")
        shown = stage.bounding_box()
        assert shown["height"] > height * 0.35, shown
        for name in ("おまかせ補正", "HDR風", "元のまま"):
            finish(page, name)
            assert stage.bounding_box() == shown, (width, height, name)
        check_saved((1080, 1440))
        assert stage.bounding_box() == shown, (width, height, "saved")
        open_tool(page, "顔")
        for part in ("シワ", "赤目", "美肌"):
            page.locator("#face-parts").get_by_text(part).click()
            assert stage.bounding_box() == shown, (width, height, part)
        open_tool(page, "背景")
        for amount in ("50", "0"):
            page.locator("#background-amount").fill(amount)
            assert stage.bounding_box() == shown, (width, height, "background", amount)
        open_tool(page, "画質")
        for choice in ("ノイズ消し", "高画質化", "元のまま"):
            page.locator("#detail-kinds").get_by_text(choice, exact=True).click()
            assert stage.bounding_box() == shown, (width, height, choice)

    select_format(page, "original")
    open_tool(page, "補正")
    for name in ("おまかせ補正", "HDR風", "元のまま"):
        finish(page, name)
        check_saved((480, 640))
    page.close()


def check_subjects(browser, url):
    """What the detector finds changes the finish once it is known."""
    plate = "{subjects: [{kind: 'food', confidence: 0.9, left: 0.12, top: 0.2, width: 0.76, height: 0.6}]}"
    page, errors = open_page(browser, url, plate, delay=1500)
    choose(page, lamp_light())
    middle = (250, 480, 340, 960)
    red, _, blue = mean(saved(page), middle)
    finish(page, "おまかせ補正")
    expect(page.locator("#look-status")).to_contain_text(CHECKING)
    first = saved(page)
    expect(page.locator("#look-status")).to_have_text("料理に合わせて整えました。", timeout=15000)
    second = saved(page)
    # Plates show how warm the lamp is, so a meal loses part of the tint, but not all of it.
    tints = [mean(photo, middle)[0] - mean(photo, middle)[2] for photo in (first, second)]
    assert 20 < tints[1] < min(tints[0], red - blue) - 15, (red - blue, tints)
    assert not errors, errors
    page.close()


def check_strong_colors(browser, url):
    """A strong color keeps its strength when the rest of the photo gets brighter."""
    page, _ = open_page(browser, url)
    image = Image.new("RGB", (480, 640), (40, 52, 36))
    ImageDraw.Draw(image).ellipse((90, 170, 390, 470), fill=(245, 120, 10))
    choose(page, image)
    for name in ("おまかせ補正", "HDR風"):
        finish(page, name)
        red, green, blue = mean(saved(page), (440, 620, 640, 820))
        assert red > 235 and green < 165 and blue < 70, (name, red, green, blue)
    page.close()


def check_large_photo(browser, url):
    """A large photo is finished once, and the strength then blends it. The saved file has the full size."""
    page, errors = open_page(browser, url)
    choose(page, dim_room((2000, 2400)))
    select_format(page, "original")
    open_tool(page, "補正")
    original = mean(saved(page))[1]
    finish(page, "HDR風")
    expect(page.locator("#look-status")).to_contain_text(READY)
    path = download(page, "JPEGを保存")
    check_jpeg(path, (2000, 2400))
    full = mean(saved(page))[1]
    page.locator("#look-amount").focus()
    for _ in range(10):
        page.locator("#look-amount").press("ArrowLeft")
    half = mean(saved(page))[1]
    assert abs(half - (original + full) / 2) < 2 and full > original + 20, (original, half, full)
    page.locator("#straighten").evaluate("slider => { slider.value = '5'; slider.dispatchEvent(new Event('input')); }")
    expect(page.locator("#save")).to_be_enabled()
    assert abs(mean(saved(page))[1] - half) < 8
    assert not errors, errors
    page.close()


def check_carousel(browser, url):
    page, errors = open_page(browser, url)
    choose(page, dim_room())
    select_format(page, "carousel")
    page.locator("#photo-input").set_input_files(upload(lamp_light(), "second.png"))
    open_tool(page, "写真")
    page.get_by_role("button", name="ZIPを準備").click()
    with ZipFile(download(page, "ZIPを保存")) as bundle:
        before = bundle.read("01.jpg"), bundle.read("02.jpg")
    open_tool(page, "補正")
    finish(page, "HDR風")
    expect(page.locator("#look-status")).to_contain_text(READY)
    open_tool(page, "写真")
    page.get_by_role("button", name="ZIPを準備").click()
    with ZipFile(download(page, "ZIPを保存")) as bundle:
        assert bundle.read("01.jpg") == before[0]
        assert bundle.read("02.jpg") != before[1]
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    args = parse_arguments(__doc__, "chromium")
    with open_browser(args.browser) as browser:
        check_looks(browser, args.url)
        check_steady_size(browser, args.url)
        check_subjects(browser, args.url)
        check_strong_colors(browser, args.url)
        check_large_photo(browser, args.url)
        check_carousel(browser, args.url)
    print(f"{args.browser}: automatic finish, HDR look, strength, subjects and exports passed.")
