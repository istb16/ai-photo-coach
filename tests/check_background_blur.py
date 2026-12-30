"""Verify the background blur on drawn photos: the subject stays, its color does not leak, reset, and exports."""
from io import BytesIO

from PIL import Image, ImageDraw, ImageStat
from playwright.sync_api import expect

from browser_support import (
    PHONE, check_jpeg, download, open_browser, open_tool, parse_arguments, record_errors, select_format, simulated_detector,
)

SIZE = (960, 1280)
SUBJECT = (330, 420, 630, 940)
KEPT = "主役を残して背景をぼかしました。"
# The outline that the model would give: the red pixels of the picture it gets, averaged over 160 × 160 cells.
RED = """({buffer, content}) => {
    const pixels = new Uint8ClampedArray(buffer);
    return Uint8ClampedArray.from({length: 25600}, (_, i) => {
        const x = Math.floor(content.x + (i % 160 + 0.5) / 160 * content.width);
        const y = Math.floor(content.y + (Math.floor(i / 160) + 0.5) / 160 * content.height);
        const at = 4 * (y * 416 + x);
        return pixels[at] > 150 && pixels[at + 1] < 100 ? 255 : 0;
    });
}"""


def upload(image, name="photo.png"):
    with BytesIO() as stream:
        image.save(stream, "PNG")
        return {"name": name, "mimeType": "image/png", "buffer": stream.getvalue()}


def striped():
    """A red box with a fine pattern, in front of gray stripes."""
    image = Image.new("RGB", SIZE, (60, 60, 60))
    draw = ImageDraw.Draw(image)
    for x in range(0, SIZE[0], 16):
        draw.rectangle((x, 0, x + 7, SIZE[1]), fill=(200, 200, 200))
    draw.rectangle(SUBJECT, fill=(220, 30, 30))
    for y in range(SUBJECT[1] + 40, SUBJECT[3] - 40, 16):
        draw.rectangle((SUBJECT[0] + 40, y, SUBJECT[2] - 40, y + 7), fill=(170, 20, 60))
    return image


def open_page(browser, url, matte=RED, others="", detection=False):
    page = browser.new_page(**PHONE)
    page.add_init_script("localStorage.setItem('ai-photo-coach-choices', '{\"camera\": {\"detection\": %s}}')" % str(detection).lower())
    page.add_init_script(simulated_detector("{matte: %s, %s}" % (matte, others)))
    errors = record_errors(page)
    assert page.goto(url).ok
    page.keyboard.press("Escape")
    page.locator("#photo-input").set_input_files(upload(striped()))
    expect(page.locator("#save")).to_be_enabled()
    select_format(page, "original")
    open_tool(page, "背景")
    return page, errors


def blur(page, amount):
    page.locator("#background-amount").evaluate(
        "(slider, value) => { slider.value = value; slider.dispatchEvent(new Event('input')); }", str(amount))


def saved(page):
    with Image.open(download(page, "JPEGを保存")) as photo:
        return photo.convert("RGB")


def spread(image, box):
    return ImageStat.Stat(image.crop(box).convert("L")).stddev[0]


def check_blur(browser, url):
    page, errors = open_page(browser, url)
    status = page.locator("#background-status")
    expect(status).to_contain_text("約20 MB")
    assert page.evaluate("window.createdWorkers") == 0
    original_file = download(page, "JPEGを保存").read_bytes()
    original = saved(page)

    blur(page, 60)
    expect(status).to_have_text(KEPT)
    expect(page.locator("#background-value")).to_have_text("60%")
    path = download(page, "JPEGを保存")
    check_jpeg(path, SIZE)
    blurred = saved(page)
    background, inside = (40, 40, 260, 1200), (380, 480, 580, 880)
    assert spread(original, background) > 60 and spread(blurred, background) < 8, spread(blurred, background)
    assert abs(spread(blurred, inside) - spread(original, inside)) < 1
    # Right beside the subject, the background stays gray, and the subject keeps its color up to its edge.
    red, green, _ = ImageStat.Stat(blurred.crop((312, 600, 322, 800))).mean
    assert red - green < 6, (red, green)
    red, green, _ = ImageStat.Stat(blurred.crop((338, 600, 348, 800))).mean
    assert red > 205 and green < 45, (red, green)

    # A weaker blur keeps more of the pattern, and the subject is only looked for once.
    blur(page, 5)
    assert spread(blurred, background) < spread(saved(page), background)
    assert page.evaluate("window.createdWorkers") == 1 and page.evaluate("window.openWorkers") == 0

    # The outline turns with the photo.
    blur(page, 60)
    open_tool(page, "水平")
    page.locator("#straighten").evaluate("slider => { slider.value = '10'; slider.dispatchEvent(new Event('input')); }")
    turned = saved(page)
    middle = (430, 560, 530, 760)
    assert spread(turned, middle) > 5 and spread(turned, (20, 40, 160, 1200)) < 10
    page.locator("#reset-level").click()

    open_tool(page, "背景")
    page.get_by_role("button", name="背景ぼかしを戻す").click()
    expect(page.locator("#background-value")).to_have_text("0%")
    assert download(page, "JPEGを保存").read_bytes() == original_file

    # The margin of a story keeps its color.
    blur(page, 100)
    select_format(page, "story")
    path = download(page, "JPEGを保存")
    check_jpeg(path, (1080, 1920))
    with Image.open(path) as story:
        assert all(abs(a - b) <= 3 for a, b in zip(story.getpixel((540, 60)), (244, 239, 229))), story.getpixel((540, 60))

    # A new photo starts without a blur.
    page.locator("#photo-input").set_input_files(upload(striped(), "second.png"))
    open_tool(page, "背景")
    expect(page.locator("#background-value")).to_have_text("0%")
    assert not errors, errors
    page.close()


def check_person(browser, url):
    """A face leads to its person where nothing stands out, and the look starts when the tool opens."""
    face = "{left: 0.42, top: 0.36, width: 0.16, height: 0.16, confidence: 0.9, points: []}"
    page, errors = open_page(browser, url, "() => new Uint8ClampedArray(25600)", "faces: () => [%s], people: %s" % (face, RED), detection=True)
    expect(page.locator("#background-status")).to_contain_text("主役を見つけました")
    assert page.evaluate("[window.createdWorkers, window.openWorkers]") == [1, 0]
    original = saved(page)
    blur(page, 60)
    expect(page.locator("#background-status")).to_have_text(KEPT)
    blurred = saved(page)
    assert spread(blurred, (40, 40, 260, 1200)) < 8 and abs(spread(blurred, (380, 480, 580, 880)) - spread(original, (380, 480, 580, 880))) < 1
    assert not errors, errors
    page.close()


def check_no_subject(browser, url):
    """Without a subject, the photo stays as it is and the reason is shown. A failed look can be tried again."""
    page, errors = open_page(browser, url, "() => new Uint8ClampedArray(25600)")
    original = saved(page)
    blur(page, 80)
    expect(page.locator("#background-status")).to_contain_text("見つからないため、ぼかしていません")
    assert saved(page).tobytes() == original.tobytes()
    assert not errors, errors
    page.close()

    page, errors = open_page(browser, url, "(message) => { window.matteLooks = (window.matteLooks ?? 0) + 1; if (window.matteLooks === 1) return null; return (%s)(message); }" % RED)
    blur(page, 80)
    expect(page.locator("#background-status")).to_contain_text("調べられませんでした")
    blur(page, 70)
    expect(page.locator("#background-status")).to_have_text(KEPT)
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    args = parse_arguments(__doc__, "chromium")
    with open_browser(args.browser) as browser:
        check_blur(browser, args.url)
        check_person(browser, args.url)
        check_no_subject(browser, args.url)
    print(f"{args.browser}: background blur, outline, turning, reset and exports passed.")
