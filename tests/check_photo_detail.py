"""Verify noise removal and finer detail: choices, waiting, sizes, failures and exports, and one real run on the GPU."""
from io import BytesIO
import random
from zipfile import ZipFile

from PIL import Image, ImageStat
from playwright.sync_api import expect

from browser_support import (
    PHONE, SOFTWARE_GPU, check_jpeg, download, open_browser, open_tool, parse_arguments, record_errors, record_requests, select_format,
)

GRAY = (120, 120, 120)
CLEANED = "ノイズを減らしました。"
SHARPENED = "細かい所をはっきりさせました。"
# A worker that paints everything in one color for each kind, once `release` is called.
SIMULATED = """
    window.jobs = [];
    window.stopped = 0;
    window.answer = null;
    window.Worker = class extends EventTarget {
        postMessage(message) {
            this.message = message;
            window.jobs.push(this);
            if (window.answer) this.respond(window.answer);
        }
        respond(type) {
            const {kind, width, height, finer} = this.message;
            const pixels = new Uint8Array(width * height * finer * finer * 4);
            const color = kind === "clean" ? [40, 160, 80, 255] : [160, 60, 60, 255];
            for (let i = 0; i < pixels.length; i += 1) pixels[i] = color[i % 4];
            this.send(type === "done" ? {type, buffer: pixels.buffer} : {type, share: 0.42});
        }
        send(data) { setTimeout(() => { if (!this.closed) this.dispatchEvent(new MessageEvent("message", {data})); }); }
        terminate() { if (!this.closed) window.stopped += 1; this.closed = true; }
    };
"""


def upload(image, name="photo.png"):
    with BytesIO() as stream:
        image.save(stream, "PNG")
        return {"name": name, "mimeType": "image/png", "buffer": stream.getvalue()}


def open_page(browser, url, image, simulated=True):
    page = browser.new_page(**PHONE)
    if simulated:
        page.add_init_script(SIMULATED)
    errors = record_errors(page)
    assert page.goto(url).ok
    page.keyboard.press("Escape")
    page.locator("#photo-input").set_input_files(upload(image))
    expect(page.locator("#save")).to_be_enabled(timeout=20_000)
    return page, errors


def choose(page, name):
    page.locator("#detail-kinds").get_by_text(name, exact=True).click()


def wait_for(page, count, expected):
    """The page's security policy rules out wait_for_function."""
    for _ in range(100):
        if page.evaluate(count) == expected:
            return
        page.wait_for_timeout(50)
    raise AssertionError(f"{count} is {page.evaluate(count)}, not {expected}")


def jobs(page):
    return page.evaluate("jobs.map(({message: {kind, width, height, finer}}) => [kind, width, height, finer])")


def saved(page):
    expect(page.locator("#save")).to_be_enabled(timeout=20_000)
    with Image.open(download(page, "JPEGを保存")) as photo:
        return photo.convert("RGB")


def close_to(color, expected):
    return all(abs(a - b) <= 4 for a, b in zip(color, expected))


def middle(image):
    return image.getpixel((image.width // 2, image.height // 2))


def check_choices(browser, url):
    page, errors = open_page(browser, url, Image.new("RGB", (1500, 2000), GRAY))
    select_format(page, "original")
    status = page.locator("#detail-status")
    original = download(page, "JPEGを保存").read_bytes()
    open_tool(page, "画質")
    expect(status).to_contain_text("約2 MB")
    expect(page.locator("#detail-strength")).to_be_hidden()
    assert jobs(page) == []

    # Saving waits until the photo is ready, and the progress is shown.
    choose(page, "ノイズ消し")
    wait_for(page, "jobs.length", 1)
    expect(page.locator("#save")).to_be_disabled()
    page.evaluate("jobs[0].respond('progress')")
    expect(status).to_have_text("処理しています。40%")
    page.evaluate("jobs[0].respond('done')")
    expect(status).to_have_text(CLEANED)
    assert close_to(middle(saved(page)), (40, 160, 80))
    assert jobs(page) == [["clean", 1500, 2000, 1]] and page.evaluate("stopped") == 1

    # The strength mixes in the original without another run.
    page.locator("#detail-amount").evaluate("slider => { slider.value = 50; slider.dispatchEvent(new Event('input')); }")
    assert close_to(middle(saved(page)), (80, 140, 100))
    assert len(jobs(page)) == 1

    # Choosing something else stops the work, and the original comes back unchanged.
    choose(page, "高画質化")
    wait_for(page, "jobs.length", 2)
    choose(page, "元のまま")
    wait_for(page, "stopped", 2)
    assert download(page, "JPEGを保存").read_bytes() == original

    # A story shows this photo smaller, which the copy from before covers.
    choose(page, "ノイズ消し")
    select_format(page, "story")
    path = download(page, "JPEGを保存")
    check_jpeg(path, (1080, 1920))
    assert len(jobs(page)) == 2
    # The margin keeps its color.
    with Image.open(path) as story:
        assert close_to(story.getpixel((540, 60)), (244, 239, 229)), story.getpixel((540, 60))
    assert not errors, errors
    page.close()


def check_enlarging(browser, url):
    """A photo smaller than its format is made finer, but cleaning never adds pixels. Other corrections go on top."""
    page, errors = open_page(browser, url, Image.new("RGB", (540, 720), GRAY))
    page.evaluate("window.answer = 'done'")
    select_format(page, "feed")
    open_tool(page, "画質")
    choose(page, "高画質化")
    expect(page.locator("#detail-status")).to_contain_text(SHARPENED)
    assert jobs(page) == [["finer", 540, 720, 2]], jobs(page)
    assert close_to(middle(saved(page)), (160, 60, 60))
    choose(page, "ノイズ消し")
    expect(page.locator("#detail-status")).to_have_text(CLEANED)
    assert jobs(page)[-1] == ["clean", 540, 720, 1]
    open_tool(page, "補正")
    page.locator("#brightness").evaluate("slider => { slider.value = -20; slider.dispatchEvent(new Event('input')); }")
    assert close_to(middle(saved(page)), (32, 128, 64))
    open_tool(page, "水平")
    page.locator("#straighten").evaluate("slider => { slider.value = 5; slider.dispatchEvent(new Event('input')); }")
    assert close_to(middle(saved(page)), (32, 128, 64))
    assert len(jobs(page)) == 2
    assert not errors, errors
    page.close()


def check_failures(browser, url):
    page, errors = open_page(browser, url, Image.new("RGB", (1200, 1600), GRAY))
    open_tool(page, "画質")
    status = page.locator("#detail-status")
    page.evaluate("window.answer = 'unsupported'")
    choose(page, "ノイズ消し")
    expect(status).to_contain_text("この端末のブラウザでは使えません")
    assert close_to(middle(saved(page)), GRAY)
    # Choosing the same again tries once more.
    page.evaluate("window.answer = 'failed'")
    choose(page, "ノイズ消し")
    expect(status).to_contain_text("もう一度選んでください")
    page.evaluate("window.answer = 'done'")
    choose(page, "ノイズ消し")
    expect(status).to_have_text(CLEANED)
    assert len(jobs(page)) == 3
    assert not errors, errors
    page.close()


def check_carousel(browser, url):
    """The ZIP waits for every photo, also for one that was changed in another format."""
    page, errors = open_page(browser, url, Image.new("RGB", (1080, 1440), GRAY))
    select_format(page, "carousel")
    page.locator("#photo-input").set_input_files(upload(Image.new("RGB", (1080, 1440), (200, 200, 200)), "second.png"))
    expect(page.locator("#save")).to_be_enabled(timeout=20_000)
    open_tool(page, "画質")
    choose(page, "ノイズ消し")
    wait_for(page, "jobs.length", 1)
    open_tool(page, "写真")
    page.locator("#bundle").click()
    page.wait_for_timeout(500)
    assert page.locator("#bundle").inner_text() == "ZIPを準備中"
    page.evaluate("window.answer = 'done'; jobs.at(-1).respond('done')")
    with ZipFile(download(page, "ZIPを保存")) as archive:
        colors = [middle(Image.open(archive.open(name)).convert("RGB")) for name in sorted(archive.namelist())]
    assert any(close_to(color, (40, 160, 80)) for color in colors) and len(colors) == 2, colors
    assert not errors, errors
    page.close()


def check_real_run(browser, url, supported):
    """The models themselves: noise goes down, edges stay, and nothing but the files of the app is requested."""
    chance = random.Random(5)
    image = Image.new("RGB", (80, 64))
    image.putdata([tuple(max(0, min(255, round((60 if x < 40 else 170) + chance.gauss(0, 14)))) for _ in range(3))
                   for y in range(64) for x in range(80)])
    page, errors = open_page(browser, url, image, simulated=False)
    requests = record_requests(page)
    select_format(page, "original")
    open_tool(page, "画質")
    status = page.locator("#detail-status")
    if not supported:
        choose(page, "ノイズ消し")
        expect(status).to_contain_text("この端末のブラウザでは使えません", timeout=20_000)
        page.close()
        return
    left, right = (8, 8, 32, 56), (48, 8, 72, 56)
    noise = ImageStat.Stat(saved(page).crop(left)).stddev[1]
    for name, done in (("ノイズ消し", CLEANED), ("高画質化", SHARPENED)):
        choose(page, name)
        expect(status).to_contain_text(done, timeout=90_000)
        result = saved(page)
        assert result.size == image.size
        dark, light = (ImageStat.Stat(result.crop(area)) for area in (left, right))
        assert dark.stddev[1] < noise * 0.6, (name, dark.stddev, noise)
        assert abs(dark.mean[1] - 60) < 6 and abs(light.mean[1] - 170) < 6, (name, dark.mean, light.mean)
    assert {request.split("/")[-1].split(".")[0] for request in requests} == {
        "detail-worker", "gpu-network", "ffdnet-color", "realesr-general-x4v3"}, requests
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    args = parse_arguments(__doc__, "chromium")
    chromium = args.browser == "chromium"
    with open_browser(args.browser) as browser:
        check_choices(browser, args.url)
        check_enlarging(browser, args.url)
        check_failures(browser, args.url)
        check_carousel(browser, args.url)
    with open_browser(args.browser, extra=SOFTWARE_GPU if chromium else ()) as browser:
        check_real_run(browser, args.url, supported=chromium)
    print(f"{args.browser}: noise removal and finer detail, waiting, failures, carousel and the real models passed.")
