"""Verify the background blur on drawn photos: the subject stays, its color does not leak, taps, reset, and exports."""
from PIL import Image, ImageDraw, ImageStat
from playwright.sync_api import expect

from browser_support import (
    PHONE, check_jpeg, download, open_browser, open_tool, parse_arguments, photo_file, record_errors, saved, select_format,
    set_slider, simulated_detector,
)

SIZE = (960, 1280)
SUBJECT = (330, 420, 630, 940)
OTHER = (720, 200, 900, 500)
KEPT = "背景をぼかしました。写真をタップすると、残す人や物を足したり外したりできます。"
FOUND = "明るい所を残します。写真をタップすると足したり外したりでき、つまみで背景をぼかせます。"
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
# What the model for taps would give: everything of the color at the point, which is red or blue, and nothing elsewhere.
TAP = """({buffer, point}) => {
    window.taps = (window.taps ?? 0) + 1;
    const pixels = new Uint8ClampedArray(buffer);
    const colorAt = (at) => pixels[at] > 150 && pixels[at + 1] < 100 ? "red" : pixels[at + 2] > 150 && pixels[at] < 100 ? "blue" : "";
    const color = colorAt(4 * (Math.floor(point.y * 512) * 512 + Math.floor(point.x * 512)));
    return Uint8ClampedArray.from({length: 262144}, (_, i) => color && colorAt(4 * i) === color ? 255 : 0);
}"""


def striped(other=False):
    """A red box with a fine pattern, in front of gray stripes, and a blue one like it further back."""
    image = Image.new("RGB", SIZE, (60, 60, 60))
    draw = ImageDraw.Draw(image)
    for x in range(0, SIZE[0], 16):
        draw.rectangle((x, 0, x + 7, SIZE[1]), fill=(200, 200, 200))
    draw.rectangle(SUBJECT, fill=(220, 30, 30))
    for y in range(SUBJECT[1] + 40, SUBJECT[3] - 40, 16):
        draw.rectangle((SUBJECT[0] + 40, y, SUBJECT[2] - 40, y + 7), fill=(170, 20, 60))
    if other:
        draw.rectangle(OTHER, fill=(20, 40, 220))
        for y in range(OTHER[1] + 40, OTHER[3] - 40, 16):
            draw.rectangle((OTHER[0] + 40, y, OTHER[2] - 40, y + 7), fill=(80, 60, 170))
    return image


def open_page(browser, url, matte=RED, others="", detection=False, photo=None):
    page = browser.new_page(**PHONE)
    page.add_init_script("localStorage.setItem('ai-photo-coach-choices', '{\"camera\": {\"detection\": %s}}')" % str(detection).lower())
    page.add_init_script(simulated_detector("{matte: %s, %s}" % (matte, others)))
    errors = record_errors(page)
    assert page.goto(url).ok
    page.keyboard.press("Escape")
    page.locator("#photo-input").set_input_files(photo_file(photo or striped()))
    expect(page.locator("#save")).to_be_enabled()
    select_format(page, "original")
    open_tool(page, "背景")
    return page, errors


def blur(page, amount):
    set_slider(page, "#background-amount", amount)


def spread(image, box):
    return ImageStat.Stat(image.crop(box).convert("L")).stddev[0]


def check_blur(browser, url):
    page, errors = open_page(browser, url)
    status = page.locator("#background-status")
    expect(status).to_contain_text("最大約30 MB")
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
    set_slider(page, "#straighten", 10)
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
    page.locator("#photo-input").set_input_files(photo_file(striped(), "second.png"))
    open_tool(page, "背景")
    expect(page.locator("#background-value")).to_have_text("0%")
    assert not errors, errors
    page.close()


def check_person(browser, url):
    """A face leads to its person where nothing stands out, and the look starts when the tool opens."""
    face = "{left: 0.42, top: 0.36, width: 0.16, height: 0.16, confidence: 0.9, points: []}"
    page, errors = open_page(browser, url, "() => new Uint8ClampedArray(25600)", "faces: () => [%s], people: %s" % (face, RED), detection=True)
    expect(page.locator("#background-status")).to_have_text(FOUND)
    assert page.evaluate("[window.createdWorkers, window.openWorkers]") == [1, 0]
    original = saved(page)
    blur(page, 60)
    expect(page.locator("#background-status")).to_have_text(KEPT)
    blurred = saved(page)
    assert spread(blurred, (40, 40, 260, 1200)) < 8 and abs(spread(blurred, (380, 480, 580, 880)) - spread(original, (380, 480, 580, 880))) < 1
    assert not errors, errors
    page.close()


def check_edges(browser, url):
    """A line of the background that the rough outline takes in is blurred, once the finer model leaves it out."""
    photo = striped()
    line = (474, 320, 485, 419)
    ImageDraw.Draw(photo).rectangle(line, fill=(220, 30, 110))
    fine = TAP.replace("pixels[at + 1] < 100 ?", "pixels[at + 1] < 100 && pixels[at + 2] < 90 ?")
    colors = []
    for others in ("", "tap: %s" % fine):
        page, errors = open_page(browser, url, others=others, photo=photo)
        blur(page, 60)
        expect(page.locator("#background-status")).to_have_text(KEPT)
        blurred = saved(page)
        red, green, _ = ImageStat.Stat(blurred.crop((477, 335, 483, 400))).mean
        colors.append(red - green)
        assert spread(blurred, (380, 480, 580, 880)) > 5
        assert not errors, errors
        page.close()
    assert colors[0] > 150 and colors[1] < 60, colors


def tap(page, x, y):
    """Tap the picture at a place in pixels of the photo, and wait for the answer."""
    before = page.evaluate("window.taps ?? 0")
    place = page.evaluate("""([x, y]) => {
        const canvas = document.querySelector("#preview");
        const at = photoDrawing.place(canvas).matrix.transformPoint({x, y});
        const bounds = document.querySelector("#background-picker").getBoundingClientRect();
        const scale = Math.min(bounds.width / canvas.width, bounds.height / canvas.height);
        return [bounds.left + bounds.width / 2 + (at.x - canvas.width / 2) * scale, bounds.top + bounds.height / 2 + (at.y - canvas.height / 2) * scale];
    }""", [x / SIZE[0], y / SIZE[1]])
    page.touchscreen.tap(*place)
    page.wait_for_function("(before) => (window.taps ?? 0) > before && !document.querySelector('.preview-frame').hasAttribute('data-working')", arg=before)


def middle_of(box):
    return (box[0] + box[2]) / 2, (box[1] + box[3]) / 2


def check_taps(browser, url):
    """A tap adds or takes away one thing, wherever the photo is in the picture."""
    page, errors = open_page(browser, url, others=f"tap: {TAP}", detection=True, photo=striped(other=True))
    status = page.locator("#background-status")
    automatic = page.get_by_role("button", name="残す人や物を自動に戻す")
    expect(status).to_have_text(FOUND)
    expect(automatic).to_be_hidden()
    red, blue = (400, 500, 560, 860), (775, 255, 845, 445)
    original = saved(page)
    sharp = lambda picture, box: abs(spread(picture, box) - spread(original, box)) < 1.5
    # Before the blur, the picture shows what stays by darkening the rest. That is not part of the photo.
    shade = lambda box: page.evaluate("""([x, y]) => {
        const picker = document.querySelector("#background-picker");
        return picker.getContext("2d").getImageData(Math.floor(x * picker.width), Math.floor(y * picker.height), 1, 1).data[3];
    }""", [middle_of(box)[0] / SIZE[0], middle_of(box)[1] / SIZE[1]])
    assert shade(red) == 0 and shade(blue) > 120
    tap(page, *middle_of(blue))
    assert shade(red) == 0 and shade(blue) == 0
    assert saved(page).tobytes() == original.tobytes()
    blur(page, 60)
    expect(status).to_have_text(KEPT)
    both = saved(page)
    assert sharp(both, red) and sharp(both, blue) and spread(both, (40, 40, 260, 1200)) < 8

    # The picture itself changes with the next tap, and nothing is left at the edge of what goes.
    tap(page, *middle_of(red))
    second = saved(page)
    assert not sharp(second, red) and sharp(second, blue)
    red_edge = ImageStat.Stat(second.crop((331, 600, 335, 800))).stddev
    assert max(red_edge) < 8, red_edge
    tap(page, *middle_of(blue))
    expect(status).to_contain_text("残す人や物がないため")
    assert saved(page).tobytes() == original.tobytes()
    page.wait_for_timeout(100)
    tap(page, 100, 1100)
    expect(status).to_contain_text("見分けられませんでした")
    automatic.click()
    expect(automatic).to_be_hidden()
    expect(status).to_have_text(KEPT)
    first = saved(page)
    assert sharp(first, red) and not sharp(first, blue)

    # Taps find their place in a turned photo, in a cropped one, and beside the margin of a story.
    open_tool(page, "水平")
    set_slider(page, "#straighten", 10)
    open_tool(page, "背景")
    tap(page, *middle_of(blue))
    expect(status).to_have_text(KEPT)
    open_tool(page, "水平")
    page.locator("#reset-level").click()
    for name in ("square", "story"):
        select_format(page, name)
        open_tool(page, "背景")
        tap(page, *middle_of(red))
        expect(status).to_have_text(KEPT)
    select_format(page, "original")
    after = saved(page)
    assert sharp(after, red) and sharp(after, blue)

    # The keys move a mark over the picture, and choose what is there.
    open_tool(page, "背景")
    picker = page.locator("#background-picker")
    picker.focus()
    count = page.evaluate("window.taps")
    for key in ("ArrowRight", "ArrowLeft", "Enter"):
        page.keyboard.press(key)
    page.wait_for_function("(count) => window.taps > count", arg=count)
    page.wait_for_function("() => !document.querySelector('.preview-frame').hasAttribute('data-working')")
    assert not sharp(saved(page), red)

    # The model leaves the memory when another tool opens.
    assert page.evaluate("window.openWorkers") == 1
    open_tool(page, "水平")
    expect(picker).to_be_hidden()
    assert page.evaluate("window.openWorkers") == 0
    assert not errors, errors
    page.close()


def check_tap_without_subject(browser, url):
    """A tap chooses where nothing was found, also without automatic detection. A failed one can be tried again."""
    page, errors = open_page(browser, url, "() => new Uint8ClampedArray(25600)", "tap: %s" % TAP, photo=striped(other=True))
    assert page.evaluate("window.createdWorkers") == 0
    tap(page, *middle_of(OTHER))
    expect(page.locator("#background-status")).to_have_text(FOUND)
    blur(page, 60)
    blurred = saved(page)
    assert spread(blurred, (775, 255, 845, 445)) > 10 and spread(blurred, (400, 500, 560, 860)) < 10
    assert not errors, errors
    page.close()

    page, errors = open_page(browser, url, others="tap: (message) => window.fails ? null : (%s)(message)" % TAP,
                             detection=True, photo=striped(other=True))
    expect(page.locator("#background-status")).to_have_text(FOUND)
    page.evaluate("window.fails = true")
    page.locator("#background-picker").click(position={"x": 195, "y": 150})
    expect(page.locator("#background-status")).to_contain_text("タップした所を調べられませんでした")
    page.evaluate("window.fails = false")
    tap(page, *middle_of(OTHER))
    expect(page.locator("#background-status")).to_have_text(FOUND)
    assert not errors, errors
    page.close()


def check_no_subject(browser, url):
    """Without a subject, the photo stays as it is and the reason is shown. A failed look can be tried again."""
    page, errors = open_page(browser, url, "() => new Uint8ClampedArray(25600)")
    original = saved(page)
    blur(page, 80)
    expect(page.locator("#background-status")).to_contain_text("主役が見つからないため、ぼかしていません")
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
        check_edges(browser, args.url)
        check_taps(browser, args.url)
        check_tap_without_subject(browser, args.url)
        check_no_subject(browser, args.url)
    print(f"{args.browser}: background blur, outline, turning, taps, reset and exports passed.")
