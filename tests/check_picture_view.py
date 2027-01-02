"""Verify the view of the picture in the editor: the photo before the edits beside it, and zooming with fingers and buttons."""
from PIL import Image, ImageDraw
from playwright.sync_api import expect

from browser_support import PHONE, open_browser, open_tool, parse_arguments, photo_file, record_errors, saved, select_format, set_slider, simulated_detector

GRAY = (120, 120, 120)
# The color in the middle of a canvas.
MIDDLE = """(canvas) => Array.from(canvas.getContext("2d").getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data.slice(0, 3))"""


def open_page(browser, url, size=(900, 1200), device=PHONE):
    page = browser.new_page(**device)
    page.add_init_script("localStorage.setItem('ai-photo-coach-choices', '{\"camera\": {\"detection\": false}}')")
    page.add_init_script(simulated_detector())
    errors = record_errors(page)
    assert page.goto(url).ok
    page.keyboard.press("Escape")
    expect(page.locator("#picture-tools")).to_be_hidden()
    add_photo(page, size)
    return page, errors


def add_photo(page, size, name="photo.png"):
    image = Image.new("RGB", size, GRAY)
    ImageDraw.Draw(image).rectangle((0, 0, size[0] // 3, size[1] // 3), fill=(200, 60, 60))
    page.locator("#photo-input").set_input_files(photo_file(image, name))
    expect(page.locator("#save")).to_be_enabled(timeout=20_000)


def middle(page, selector):
    return page.locator(selector).evaluate(MIDDLE)


def box(page, selector="#preview"):
    return page.locator(selector).bounding_box()


def zoom(page):
    return box(page)["width"] / page.locator(".picture-pane.is-after").bounding_box()["width"]


def touch(page, steps):
    """Fingers on the screen: each step has their places, and an empty one lifts them."""
    client = page.context.new_cdp_session(page)
    held = 0
    for points in steps:
        kind = "touchEnd" if len(points) < held else "touchStart" if len(points) > held else "touchMove"
        client.send("Input.dispatchTouchEvent", {
            "type": kind, "touchPoints": [{"x": x, "y": y, "id": index} for index, (x, y) in enumerate(points)],
        })
        held = len(points)


def center(page, selector=".picture-pane.is-after"):
    area = box(page, selector)
    return area["x"] + area["width"] / 2, area["y"] + area["height"] / 2


def pinch(page, x, y, start=40, end=100):
    between = (start + end) / 2
    touch(page, [[(x - start, y)], [(x - start, y), (x + start, y)], [(x - between, y), (x + between, y)],
                 [(x - end, y), (x + end, y)], []])


def check_comparison(browser, url):
    """The photo before every edit, also below stacked ones, follows the format. The saved picture stays the same."""
    page, errors = open_page(browser, url)
    compare, before = page.locator("#compare-edits"), page.locator("#before-picture")
    open_tool(page, "補正")
    set_slider(page, "#brightness", -30)
    edited = saved(page)
    compare.click()
    expect(before).to_be_visible()
    expect(compare).to_have_attribute("aria-pressed", "true")
    assert middle(page, "#before-picture") == list(GRAY) and middle(page, "#preview") == [84, 84, 84]
    left, right = box(page, ".picture-pane.is-before"), box(page, ".picture-pane.is-after")
    assert left["width"] == right["width"] and left["x"] + left["width"] < right["x"], (left, right)
    assert saved(page).tobytes() == edited.tobytes()

    # The edited side follows the controls, and stacking keeps the very first photo on the other side.
    page.locator("#stack-edits").click()
    expect(page.locator("#undo-stack")).to_be_enabled(timeout=20_000)
    set_slider(page, "#brightness", -30)
    page.wait_for_function("() => document.querySelector('#preview').getContext('2d').getImageData(540, 720, 1, 1).data[0] === 59")
    assert middle(page, "#before-picture") == list(GRAY)

    for name in ("story", "carousel", "original"):
        select_format(page, name)
        expect(page.locator("#save")).to_be_enabled(timeout=20_000)
        page.wait_for_function("""() => {
            const [before, after] = ["#before-picture", "#preview"].map((name) => document.querySelector(name));
            return before.width === after.width && before.height === after.height;
        }""")
        assert middle(page, "#before-picture") == list(GRAY), name

    compare.click()
    expect(before).to_be_hidden()
    assert before.evaluate("(canvas) => canvas.width") == 0

    # A new photo starts alone. A wide one sits above the other.
    compare.click()
    add_photo(page, (1200, 600), "wide.png")
    expect(before).to_be_hidden()
    compare.click()
    top, bottom = box(page, ".picture-pane.is-before"), box(page, ".picture-pane.is-after")
    assert top["y"] + top["height"] < bottom["y"] and top["x"] == bottom["x"], (top, bottom)
    assert not errors, errors
    page.close()


def check_zoom(browser, url):
    page, errors = open_page(browser, url)
    zoom_in, zoom_out = (page.get_by_role("button", name=name) for name in ("写真を拡大", "写真を縮小"))
    whole = box(page)
    expect(zoom_out).to_be_hidden()
    zoom_in.click()
    expect(page.locator("#zoom-level")).to_have_text("2.0倍")
    assert abs(zoom(page) - 2) < 0.01
    zoom_in.click()
    expect(zoom_in).to_be_disabled()
    # The arrow keys reach the edge of the picture and stop there.
    for _ in range(40):
        page.keyboard.press("ArrowUp")
    at_top = box(page)
    page.keyboard.press("ArrowUp")
    assert box(page) == at_top and at_top["y"] > box(page, ".preview-frame")["y"] - whole["height"] * 0.3, at_top
    zoom_out.click()
    zoom_out.click()
    expect(zoom_out).to_be_hidden()
    assert box(page) == whole

    # The place between two fingers stays there. One finger then moves the picture, up to its edge.
    x, y = center(page)
    pinch(page, x + 20, y + 30)
    assert 2.3 < zoom(page) < 2.7, zoom(page)
    moved = box(page)
    share = (x + 20 - moved["x"]) / moved["width"]
    assert abs(share - (x + 20 - whole["x"]) / whole["width"]) < 0.01, share
    touch(page, [[(x, y)], [(x + 30, y)], [(x + 60, y)], []])
    assert abs(box(page)["x"] - moved["x"] - 60) < 1, (box(page), moved)
    for _ in range(4):
        touch(page, [[(x - 100, y)], [(x, y)], [(x + 100, y)], []])
    edge = box(page, ".picture-pane.is-after")
    assert abs(box(page)["x"] - edge["x"]) < 20, box(page)

    # Both pictures show the same place.
    page.locator("#compare-edits").click()
    before, after = box(page, "#before-picture"), box(page)
    assert before["width"] == after["width"] and abs(after["x"] - before["x"] - (center(page)[0] - center(page, ".is-before")[0])) < 0.1
    page.locator("#compare-edits").click()

    # A double tap shows the whole picture, and the place at the tap again. Another photo starts whole.
    page.touchscreen.tap(x, y)
    page.touchscreen.tap(x, y)
    assert box(page) == whole
    page.wait_for_timeout(400)
    page.touchscreen.tap(x, y)
    page.touchscreen.tap(x, y)
    assert abs(zoom(page) - 2.5) < 0.01
    add_photo(page, (900, 1200), "second.png")
    assert box(page) == whole
    assert not errors, errors
    page.close()


def check_tools(browser, url):
    """Painting and tapping still reach the right place, and two fingers only move the picture."""
    page, errors = open_page(browser, url)
    select_format(page, "original")
    open_tool(page, "消しゴム")
    painter = page.locator("#mark-painter")
    expect(painter).to_be_visible()
    count = """(canvas) => {
        const { width, height } = canvas;
        const data = canvas.getContext("2d").getImageData(0, 0, width, height).data;
        let [count, x, y] = [0, 0, 0];
        for (let i = 3; i < data.length; i += 4) if (data[i]) {
            count += 1; x += (i >> 2) % width / width; y += Math.floor((i >> 2) / width) / height;
        }
        return count ? [count, x / count, y / count] : [0];
    }"""
    x, y = center(page)
    pinch(page, x, y)
    assert zoom(page) > 2
    assert painter.evaluate(count) == [0], "Two fingers must not paint"
    picture = box(page)
    place = (x + 50, y - 40)
    touch(page, [[place], [(place[0] + 1, place[1])], []])
    amount, across, down = painter.evaluate(count)
    shown = box(page, "#mark-painter")
    assert amount > 0 and box(page) == picture
    # The overlay keeps the shape of the picture inside its pane.
    ratio = min(shown["width"] / 900, shown["height"] / 1200)
    expected = [(place[0] - shown["x"] - shown["width"] / 2) / (900 * ratio) + 0.5,
                (place[1] - shown["y"] - shown["height"] / 2) / (1200 * ratio) + 0.5]
    assert abs(across - expected[0]) < 0.01 and abs(down - expected[1]) < 0.01, (across, down, expected)

    # Moving the picture is not a tap for the tool below.
    open_tool(page, "背景")
    picker = page.locator("#background-picker")
    expect(picker).to_be_visible()
    page.evaluate("""() => {
        window.clicks = 0;
        document.querySelector("#background-picker").addEventListener("click", () => { window.clicks += 1; });
    }""")
    touch(page, [[(x, y)], [(x + 20, y)], [(x + 40, y)], []])
    assert page.evaluate("window.clicks") == 0
    page.touchscreen.tap(x, y)
    assert page.evaluate("window.clicks") == 1
    assert not errors, errors
    page.close()


def check_mouse(browser, url):
    """On a wide screen the mouse drags the picture, also beyond its frame, and the trackpad zooms."""
    page, errors = open_page(browser, url, device={"viewport": {"width": 1280, "height": 900}})
    x, y = center(page)
    alone = box(page)
    page.locator("#compare-edits").click()
    assert box(page)["width"] > alone["width"] * 0.55, box(page)
    page.locator("#compare-edits").click()
    page.mouse.move(x, y)
    page.keyboard.down("Control")
    page.mouse.wheel(0, -50)
    page.keyboard.up("Control")
    page.wait_for_function("() => document.querySelector('.preview-frame').hasAttribute('data-zoomed')")
    start = box(page)
    page.mouse.down()
    page.mouse.move(x - 20, y, steps=3)
    page.mouse.up()
    assert abs(box(page)["x"] - start["x"] + 20) < 1, (box(page), start)
    page.mouse.move(x + 50, y)
    assert abs(box(page)["x"] - start["x"] + 20) < 1
    page.mouse.dblclick(x, y)
    assert box(page) == alone
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    args = parse_arguments(__doc__)
    with open_browser() as browser:
        check_comparison(browser, args.url)
        check_zoom(browser, args.url)
        check_tools(browser, args.url)
        check_mouse(browser, args.url)
    print("Comparing with the photo before the edits, and zooming with fingers, buttons, keys and the mouse passed.")
