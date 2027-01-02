"""Verify the repair of old photos and the eraser: choices, marks, waiting, failures and exports, and one real run of the models."""
import random

from PIL import Image, ImageChops, ImageDraw, ImageStat
from playwright.sync_api import expect

from browser_support import (
    PHONE, download, open_browser, open_tool, parse_arguments, photo_file, record_errors, record_requests, saved,
    select_format, set_slider,
)

GRAY = (120, 120, 120)
GREEN = (40, 160, 80)
# A worker for the repairs that finds one square scratch and the shadow in `shadow`, fills with green and colors everything red, once `answer` is set.
# The detector finds one face, whose eyes lie at the places in `eyes`.
SIMULATED = """
    window.jobs = [];
    window.stopped = 0;
    window.answer = null;
    window.eyes = null;
    window.shadow = null;
    window.Worker = class extends EventTarget {
        constructor(file) { super(); this.file = file; }
        postMessage(message) {
            if (this.file === "detector-worker.js") {
                const points = Array.from({length: 478}, () => ({x: 0.5, y: 0.5}));
                for (const [index, [x, y]] of Object.entries(window.eyes ?? {})) points[index] = {x, y};
                const face = {left: 0.2, top: 0.2, width: 0.6, height: 0.6, points: [{x: 0.4, y: 0.4}, {x: 0.6, y: 0.4}]};
                const data = {init: {type: "ready"}, faces: {type: "faces", faces: window.eyes ? [face] : []},
                    facePoints: {type: "facePoints", score: 5, points}}[message.type];
                setTimeout(() => this.dispatchEvent(new MessageEvent("message", {data})));
                return;
            }
            window.jobs.push({message, respond: (type) => this.respond(message, type)});
            if (window.answer) this.respond(message, window.answer);
        }
        respond({type: kind, buffer, marks, width, height, large}, type) {
            let result = new Uint8ClampedArray(buffer);
            if (kind === "scratches") {
                result = new Uint8ClampedArray(width * height);
                for (let y = Math.floor(height * 0.4); y < height * 0.6; y += 1) result.fill(255, y * width + Math.floor(width * 0.4), y * width + Math.floor(width * 0.6));
            } else if (kind === "shadow") {
                const [left, top, right, bottom] = window.shadow ?? [0, 0, 0, 0];
                result = Uint8ClampedArray.from({length: 128 * 128}, (_, i) => {
                    const [x, y] = [(i % 128 + 0.5) / 128, (Math.floor(i / 128) + 0.5) / 128];
                    return x > left && x < right && y > top && y < bottom ? 1 : 0;
                });
            } else if (kind === "fill") {
                const marked = new Uint8Array(marks);
                const size = large ?? {width, height};
                if (large) result = new Uint8ClampedArray(large.buffer);
                for (let i = 0; i < result.length / 4; i += 1) {
                    const [x, y] = [i % size.width, Math.floor(i / size.width)];
                    if (marked[Math.floor(y * height / size.height) * width + Math.floor(x * width / size.width)]) result.set([40, 160, 80, 255], 4 * i);
                }
            } else for (let i = 0; i < result.length; i += 4) result.set([200, 60, 60, 255], i);
            setTimeout(() => { if (!this.closed) this.dispatchEvent(new MessageEvent("message", {data: {type, buffer: result.buffer}})); });
        }
        terminate() { if (!this.closed && this.file === "repair-worker.js") window.stopped += 1; this.closed = true; }
    };
"""


def open_page(browser, url, image, simulated=True):
    page = browser.new_page(**PHONE)
    if simulated:
        page.add_init_script(SIMULATED)
    errors = record_errors(page)
    assert page.goto(url).ok
    page.keyboard.press("Escape")
    page.locator("#photo-input").set_input_files(photo_file(image))
    expect(page.locator("#save")).to_be_enabled(timeout=20_000)
    select_format(page, "original")
    return page, errors


def choose(page, name):
    page.locator("#repair-choices").get_by_text(name, exact=True).click()


def wait_for(page, count, expected):
    """The page's security policy rules out wait_for_function."""
    for _ in range(100):
        if page.evaluate(count) == expected:
            return
        page.wait_for_timeout(50)
    raise AssertionError(f"{count} is {page.evaluate(count)}, not {expected}")


def kinds(page):
    return page.evaluate("jobs.map(({message}) => message.type)")


def close_to(color, expected, tolerance=6):
    return all(abs(a - b) <= tolerance for a, b in zip(color, expected))


def at(image, x, y):
    return image.getpixel((int(image.width * x), int(image.height * y)))


def paint(page, points):
    """Draw a line on the picture through points given as shares of it."""
    box = page.locator("#mark-painter").bounding_box()
    width, height = page.evaluate("[canvas.width, canvas.height]")
    scale = min(box["width"] / width, box["height"] / height)
    places = [(box["x"] + box["width"] / 2 + (x - 0.5) * width * scale, box["y"] + box["height"] / 2 + (y - 0.5) * height * scale)
              for x, y in points]
    page.mouse.move(*places[0])
    page.mouse.down()
    for place in places[1:]:
        page.mouse.move(*place, steps=4)
    page.mouse.up()


def check_scratches(browser, url):
    page, errors = open_page(browser, url, Image.new("RGB", (900, 1200), GRAY))
    status = page.locator("#repair-status")
    original = download(page, "JPEGを保存").read_bytes()
    open_tool(page, "古い写真")
    expect(status).to_contain_text("約40 MB")
    expect(page.locator("#edit-marks")).to_be_hidden()
    assert kinds(page) == []

    # Saving waits until the scratches are filled.
    choose(page, "傷を直す")
    wait_for(page, "jobs.length", 1)
    expect(page.locator("#save")).to_be_disabled()
    expect(status).to_contain_text("傷を探して")
    page.evaluate("window.answer = 'done'; jobs[0].respond('done')")
    expect(status).to_contain_text("傷を直しました")
    result = saved(page)
    assert result.size == (900, 1200)
    assert close_to(at(result, 0.5, 0.5), GREEN) and close_to(at(result, 0.2, 0.2), GRAY), at(result, 0.5, 0.5)
    assert kinds(page) == ["scratches", "fill"]

    # A mark that is taken away keeps the photo as it was, and one that is added gets repaired.
    page.locator("#edit-marks").click()
    page.locator("#mark-modes").get_by_text("消す", exact=True).click()
    paint(page, [(0.38, 0.5), (0.62, 0.5)])
    result = saved(page)
    assert close_to(at(result, 0.5, 0.5), GRAY) and close_to(at(result, 0.5, 0.44), GREEN), at(result, 0.5, 0.5)
    page.locator("#mark-modes").get_by_text("足す", exact=True).click()
    paint(page, [(0.2, 0.2), (0.4, 0.2)])
    assert close_to(at(saved(page), 0.3, 0.2), GREEN)
    assert kinds(page) == ["scratches", "fill", "fill", "fill"]
    page.locator("#reset-marks").click()
    result = saved(page)
    assert close_to(at(result, 0.5, 0.5), GREEN) and close_to(at(result, 0.3, 0.2), GRAY)

    # Without the repair, the file is the same as before. With it again, nothing has to be looked for.
    count = len(kinds(page))
    choose(page, "傷を直す")
    assert download(page, "JPEGを保存").read_bytes() == original
    choose(page, "傷を直す")
    assert close_to(at(saved(page), 0.5, 0.5), GREEN)
    assert len(kinds(page)) == count
    assert not errors, errors
    page.close()


def check_eyes(browser, url):
    """An eye that looks like a scratch to the model stays."""
    page, errors = open_page(browser, url, Image.new("RGB", (900, 1200), GRAY))
    # Both eyes lie near the middle, where the scratch is found. The first two points give the size of the face.
    page.evaluate("window.answer = 'done'; window.eyes = {0: [0.17, 0.17], 1: [0.83, 0.83], 33: [0.46, 0.5], 133: [0.49, 0.5], 362: [0.51, 0.5], 263: [0.54, 0.5]}")
    open_tool(page, "古い写真")
    choose(page, "傷を直す")
    expect(page.locator("#repair-status")).to_contain_text("傷を直しました")
    result = saved(page)
    green = sum(close_to(result.getpixel((x, y)), GREEN) for x in range(370, 530, 4) for y in range(490, 710, 4))
    gray = sum(close_to(result.getpixel((x, y)), GRAY) for x in range(370, 530, 4) for y in range(490, 710, 4))
    assert gray > 30 and green > 1000, (gray, green)
    assert not errors, errors
    page.close()


def check_tones(browser, url):
    """Fading is corrected without a model, and color keeps the light of the photo."""
    image = Image.linear_gradient("L").resize((600, 800)).point(lambda value: 90 + value * 80 // 255).convert("RGB")
    page, errors = open_page(browser, url, image)
    open_tool(page, "古い写真")
    choose(page, "色あせを直す")
    expect(page.locator("#repair-status")).to_have_text("色あせを直しました。")
    result = saved(page)
    assert at(result, 0.5, 0.02)[0] < 20 and at(result, 0.5, 0.98)[0] > 225, (at(result, 0.5, 0.02), at(result, 0.5, 0.98))
    assert kinds(page) == []
    page.evaluate("window.answer = 'done'")
    choose(page, "カラー化")
    expect(page.locator("#repair-status")).to_contain_text("AIが推定した色")
    before = ImageStat.Stat(result.convert("L")).mean[0]
    colored = saved(page)
    red, green, _ = at(colored, 0.5, 0.5)
    assert red > green + 60, (red, green)
    assert abs(ImageStat.Stat(colored.convert("L")).mean[0] - before) < 8
    set_slider(page, "#repair-amount", 50)
    red_half, green_half, _ = at(saved(page), 0.5, 0.5)
    assert 20 < red_half - green_half < (red - green) * 0.7, (red_half, green_half)
    set_slider(page, "#repair-amount", 0)
    assert close_to(at(saved(page), 0.5, 0.5), at(result, 0.5, 0.5))
    assert kinds(page) == ["colors"]
    assert not errors, errors
    page.close()


def check_own_color(browser, url):
    """A photo in color keeps its colors, and does not get paler where its fading is corrected."""
    image = Image.new("RGB", (600, 800), (190, 120, 50))
    drawing = ImageDraw.Draw(image)
    for i, color in enumerate([(200, 150, 60), (60, 90, 50), (170, 60, 40), (215, 190, 150), (70, 50, 30)]):
        drawing.rectangle((60, 80 + 130 * i, 540, 170 + 130 * i), color)
    page, errors = open_page(browser, url, image)
    page.evaluate("window.answer = 'done'")
    original = download(page, "JPEGを保存").read_bytes()
    open_tool(page, "古い写真")
    choose(page, "カラー化")
    expect(page.locator("#repair-status")).to_contain_text("今の色を残しました")
    expect(page.locator("#repair-strength")).to_be_hidden()
    assert download(page, "JPEGを保存").read_bytes() == original
    assert kinds(page) == []
    choose(page, "カラー化")
    choose(page, "色あせを直す")
    vividness = [ImageStat.Stat(picture.convert("YCbCr")).mean[2] - ImageStat.Stat(picture.convert("YCbCr")).mean[1] for picture in (image, saved(page))]
    assert vividness[1] > vividness[0], vividness
    assert not errors, errors
    page.close()


def check_eraser(browser, url):
    page, errors = open_page(browser, url, Image.new("RGB", (900, 1200), GRAY))
    original = download(page, "JPEGを保存").read_bytes()
    open_tool(page, "消しゴム")
    status = page.locator("#eraser-status")
    expect(status).to_contain_text("約30 MB")
    erase = page.locator("#erase-marked")
    expect(erase).to_be_disabled()
    paint(page, [(0.3, 0.3), (0.5, 0.3)])
    expect(erase).to_be_enabled()
    # The paint itself is never saved.
    assert download(page, "JPEGを保存").read_bytes() == original
    page.locator("#clear-eraser").click()
    expect(erase).to_be_disabled()

    paint(page, [(0.3, 0.3), (0.5, 0.3)])
    # Without the choice, nobody looks for a shadow.
    page.get_by_text("影も消す", exact=True).click()
    erase.click()
    wait_for(page, "jobs.length", 1)
    assert page.evaluate("jobs[0].message.guided")
    expect(page.locator("#save")).to_be_disabled()
    expect(status).to_contain_text("消しています")
    page.evaluate("window.answer = 'done'; jobs[0].respond('done')")
    expect(status).to_contain_text("塗った所を消しました")
    result = saved(page)
    assert close_to(at(result, 0.4, 0.3), GREEN) and close_to(at(result, 0.4, 0.6), GRAY)
    # The second one goes on top, and both can be taken back.
    page.locator("#mark-painter").focus()
    page.keyboard.press("ArrowDown")
    page.keyboard.press("Enter")
    erase.click()
    expect(erase).to_be_disabled()
    result = saved(page)
    assert close_to(at(result, 0.4, 0.3), GREEN) and close_to(at(result, 0.5, 0.54), GREEN), at(result, 0.5, 0.54)
    # Another format shows the same photo.
    select_format(page, "feed")
    assert close_to(at(saved(page), 0.4, 0.3), GREEN)
    select_format(page, "original")
    open_tool(page, "消しゴム")
    undo = page.locator("#undo-eraser")
    undo.click()
    assert close_to(at(saved(page), 0.5, 0.54), GRAY)
    undo.click()
    expect(undo).to_be_disabled()
    assert download(page, "JPEGを保存").read_bytes() == original
    assert not errors, errors
    page.close()


def check_shadow(browser, url):
    """The shadow that was found goes together with what is painted, and comes back with it."""
    page, errors = open_page(browser, url, Image.new("RGB", (900, 1200), GRAY))
    open_tool(page, "消しゴム")
    status = page.locator("#eraser-status")
    # The squares that are looked at reach from 0.36, 0.32 and 0.27 across, and from 0.39, 0.37 and 0.33 down.
    page.evaluate("window.answer = 'done'; window.shadow = [0.55, 0.6, 0.9, 0.9]")
    set_slider(page, "#eraser-width", 5)
    paint(page, [(0.45, 0.5), (0.55, 0.5)])
    expect(status).to_contain_text("影や映り込みも探して")
    page.locator("#erase-marked").click()
    expect(status).to_contain_text("影や映り込みを消しました")
    assert page.evaluate("jobs.map(({message}) => message.type)") == ["shadow"] * 3 + ["fill"]
    result = saved(page)
    assert close_to(at(result, 0.5, 0.5), GREEN) and close_to(at(result, 0.6, 0.56), GREEN), at(result, 0.6, 0.56)
    assert close_to(at(result, 0.4, 0.56), GRAY) and close_to(at(result, 0.6, 0.44), GRAY)
    page.locator("#undo-eraser").click()
    assert close_to(at(saved(page), 0.6, 0.56), GRAY)
    # Nothing found: only what is painted goes.
    page.evaluate("window.shadow = null")
    paint(page, [(0.45, 0.5), (0.55, 0.5)])
    page.locator("#erase-marked").click()
    expect(status).to_contain_text("塗った所を消しました")
    assert close_to(at(saved(page), 0.6, 0.56), GRAY)
    assert not errors, errors
    page.close()


def check_gaps(browser, url):
    """A thin gap between two strokes goes with them, and a wide one stays."""
    for distance, color in [(0.1, GREEN), (0.15, GRAY)]:
        page, errors = open_page(browser, url, Image.new("RGB", (1000, 1000), GRAY))
        page.evaluate("window.answer = 'done'")
        open_tool(page, "消しゴム")
        set_slider(page, "#eraser-width", 8)
        for y in (0.4, 0.4 + distance):
            paint(page, [(0.35, y), (0.65, y)])
        page.locator("#erase-marked").click()
        expect(page.locator("#eraser-status")).to_contain_text("塗った所を消しました")
        middle = at(saved(page), 0.5, 0.4 + distance / 2)
        assert close_to(middle, color), (distance, middle)
        assert not errors, errors
        page.close()


def check_failures(browser, url):
    page, errors = open_page(browser, url, Image.new("RGB", (900, 1200), GRAY))
    page.evaluate("window.answer = 'failed'")
    open_tool(page, "古い写真")
    status = page.locator("#repair-status")
    choose(page, "カラー化")
    expect(status).to_contain_text("もう一度選んでください")
    assert close_to(at(saved(page), 0.5, 0.5), GRAY)
    # Choosing the same again tries once more.
    page.evaluate("window.answer = 'done'")
    choose(page, "カラー化")
    expect(status).to_contain_text("AIが推定した色")
    assert kinds(page) == ["colors", "colors"]
    choose(page, "カラー化")

    # What is painted stays after a failure.
    open_tool(page, "消しゴム")
    page.evaluate("window.answer = 'failed'")
    paint(page, [(0.3, 0.3), (0.5, 0.3)])
    page.locator("#erase-marked").click()
    expect(page.locator("#eraser-status")).to_contain_text("もう一度「消す」")
    page.evaluate("window.answer = 'done'")
    page.locator("#erase-marked").click()
    expect(page.locator("#eraser-status")).to_contain_text("塗った所を消しました")
    assert close_to(at(saved(page), 0.4, 0.3), GREEN)

    # Leaving out what is being worked on stops it, and the photo is ready at once.
    open_tool(page, "古い写真")
    page.evaluate("window.answer = null")
    stopped = page.evaluate("stopped")
    choose(page, "傷を直す")
    wait_for(page, "jobs.at(-1).message.type", "scratches")
    choose(page, "傷を直す")
    wait_for(page, "stopped", stopped + 1)
    assert close_to(at(saved(page), 0.5, 0.5), GRAY)
    assert not errors, errors
    page.close()


def check_silence(browser, url):
    """A worker that never answers is given up, and saving works again."""
    page, errors = open_page(browser, url, Image.new("RGB", (900, 1200), GRAY))
    open_tool(page, "古い写真")
    page.clock.install()
    choose(page, "カラー化")
    wait_for(page, "jobs.length", 1)
    page.clock.run_for(110_000)
    expect(page.locator("#save")).to_be_disabled()
    page.clock.run_for(15_000)
    expect(page.locator("#repair-status")).to_contain_text("もう一度選んでください")
    expect(page.locator("#save")).to_be_enabled()
    assert page.evaluate("stopped") == 1
    page.evaluate("window.answer = 'done'")
    choose(page, "カラー化")
    page.clock.run_for(1000)
    expect(page.locator("#repair-status")).to_contain_text("AIが推定した色")
    assert not errors, errors
    page.close()


def check_tiles(browser, url):
    """Something taken off a tiled wall leaves the lines of the tiles whole."""
    wall = Image.new("RGB", (640, 640), (205, 205, 215))
    drawing = ImageDraw.Draw(wall)
    for at in range(0, 640, 32):
        drawing.line((at, 0, at, 640), (90, 95, 130), 3)
        drawing.line((0, at, 640, at), (90, 95, 130), 3)
    photo = wall.copy()
    ImageDraw.Draw(photo).ellipse((270, 260, 350, 340), (150, 60, 40))
    page, errors = open_page(browser, url, photo, simulated=False)
    open_tool(page, "消しゴム")
    set_slider(page, "#eraser-width", 20)
    paint(page, [(0.43, 0.43), (0.54, 0.43), (0.54, 0.47), (0.43, 0.47), (0.43, 0.51), (0.54, 0.51)])
    page.locator("#erase-marked").click()
    expect(page.locator("#eraser-status")).to_contain_text("塗った所を消しました", timeout=60_000)
    area = (250, 240, 370, 360)
    wrong = ImageStat.Stat(ImageChops.difference(saved(page).crop(area), wall.crop(area))).mean
    assert max(wrong) < 8, wrong
    assert not errors, errors
    page.close()


def check_sharpness(browser, url):
    """What is erased from a large photo is filled as finely as its surroundings."""
    ground = Image.effect_noise((1500, 1500), 60)
    photo = ground.copy()
    ImageDraw.Draw(photo).ellipse((550, 550, 950, 950), 20)
    page, errors = open_page(browser, url, photo.convert("RGB"), simulated=False)
    open_tool(page, "消しゴム")
    set_slider(page, "#eraser-width", 20)
    paint(page, [(0.43, 0.43), (0.57, 0.43), (0.57, 0.5), (0.43, 0.5), (0.43, 0.57), (0.57, 0.57)])
    page.locator("#erase-marked").click()
    expect(page.locator("#eraser-status")).to_contain_text("塗った所を消しました", timeout=60_000)
    result = saved(page).convert("L")
    inside, outside = (ImageStat.Stat(result.crop(area)).stddev[0] for area in [(620, 620, 880, 880), (40, 40, 300, 300)])
    assert inside > 0.8 * outside, (inside, outside)
    assert not errors, errors
    page.close()


def check_real_run(browser, url):
    """The models themselves: a scratch goes, a dot is erased, color appears, and only files of the app are requested."""
    chance = random.Random(5)
    image = Image.new("L", (360, 480))
    image.putdata([max(0, min(255, round((170 if y < 240 else 90) + chance.gauss(0, 5)))) for y in range(480) for _ in range(360)])
    drawing = ImageDraw.Draw(image)
    drawing.line([(20, 30), (90, 150), (150, 300), (170, 470)], 250, 4)
    drawing.ellipse((240, 90, 290, 140), 20)
    page, errors = open_page(browser, url, image.convert("RGB"), simulated=False)
    requests = record_requests(page)
    open_tool(page, "古い写真")
    choose(page, "傷を直す")
    expect(page.locator("#repair-status")).to_contain_text("傷を直しました", timeout=60_000)
    result = saved(page).convert("L")
    left, before = (sum(picture.histogram()[220:]) for picture in (result, image))
    assert left < before / 2, (left, before)
    open_tool(page, "消しゴム")
    set_slider(page, "#eraser-width", 20)
    paint(page, [(0.73, 0.23), (0.74, 0.25)])
    page.locator("#erase-marked").click()
    expect(page.locator("#eraser-status")).to_contain_text("塗った所を消しました", timeout=60_000)
    dot = ImageStat.Stat(saved(page).convert("L").crop((245, 95, 285, 135))).mean[0]
    assert dot > 140, dot
    open_tool(page, "古い写真")
    choose(page, "カラー化")
    expect(page.locator("#repair-status")).to_contain_text("AIが推定した色", timeout=60_000)
    assert max(ImageStat.Stat(saved(page).convert("HSV")).mean[1:2]) > 5
    assert all(request.startswith(url) for request in requests), requests
    names = {request.split("/")[-1].split(".")[0] for request in requests}
    assert {"repair-worker", "scratches-1", "colors-1", "colors-4", "background-1", "background-2", "shadows-1"} <= names, names
    assert not {"nanodet-plus-416", "outline"} & names, names
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    args = parse_arguments(__doc__, "chromium")
    with open_browser(args.browser) as browser:
        check_scratches(browser, args.url)
        check_eyes(browser, args.url)
        check_tones(browser, args.url)
        check_own_color(browser, args.url)
        check_eraser(browser, args.url)
        check_shadow(browser, args.url)
        check_gaps(browser, args.url)
        check_failures(browser, args.url)
        check_silence(browser, args.url)
        check_tiles(browser, args.url)
        check_sharpness(browser, args.url)
        check_real_run(browser, args.url)
    print(f"{args.browser}: scratches, marks, eyes, fading, color, the eraser, failures and the real models passed.")
