"""Verify the face corrections on a drawn face, their loading and messages, and the rows of buttons that scroll."""
from io import BytesIO
import json
from math import cos, pi, sin
from pathlib import Path
import random

from PIL import Image, ImageDraw, ImageStat
from playwright.sync_api import expect

from browser_support import (
    PHONE, check_jpeg, download, open_browser, open_tool, parse_arguments, record_errors, select_format, simulated_detector,
)

SIZE = (1080, 1440)
MIDDLE = (540, 700)
SKIN = (214, 168, 142)
WALL = (90, 110, 130)
OUTLINE = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
           152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109]
RIGHT_EYE = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246]
LEFT_EYE = [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466]
LIPS = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185]
EYES = ((-105, -70), (105, -70))
SPOT = (-120, 90)
MOLE = (130, 110)
PHOTO = Path(__file__).with_name("fixtures") / "composition" / "full-body.jpg"


def face_points():
    """The points that the app reads, placed on the drawn face. The others stay in the middle."""
    points = [(0, 0)] * 478
    for i, index in enumerate(OUTLINE):
        points[index] = (270 * sin(i * pi / 18), -360 * cos(i * pi / 18))
    for (x, y), edge, side, iris in zip(EYES, (RIGHT_EYE, LEFT_EYE), (-1, 1), (468, 473)):
        for i, index in enumerate(edge):
            points[index] = (x + side * 54 * cos(i * pi / 8), y + 24 * sin(i * pi / 8))
        for i, (right, down) in enumerate(((0, 0), (20, 0), (0, -20), (-20, 0), (0, 20))):
            points[iris + i] = (x + right, y + down)
    for i, index in enumerate(LIPS):
        points[index] = (-80 * cos(i * pi / 10), 180 + 26 * sin(i * pi / 10))
    for side, brow in ((-1, (70, 63, 105, 66, 107, 55, 65, 52, 53, 46)), (1, (300, 293, 334, 296, 336, 285, 295, 282, 283, 276))):
        for i, index in enumerate(brow):
            points[index] = (side * (160 - 26 * (i if i < 5 else 9 - i)), -130 if i < 5 else -118)
    for index, x in zip((64, 98, 97, 2, 326, 327, 294), (-45, -28, -14, 0, 14, 28, 45)):
        points[index] = (x, 70)
    points[168] = (0, -75)
    return points


def found_face():
    """Answers for a face whose first and second look use the same square."""
    points = face_points()
    left, right = min(x for x, _ in points), max(x for x, _ in points)
    top, bottom = min(y for _, y in points), max(y for _, y in points)
    size = 1.5 * max(right - left, bottom - top)
    middle = ((left + right) / 2, (top + bottom) / 2)
    places = [{"x": (x - middle[0]) / size + 0.5, "y": (y - middle[1]) / size + 0.5} for x, y in points]
    eyes = [{"x": (MIDDLE[0] + x) / SIZE[0], "y": (MIDDLE[1] + y) / SIZE[1]} for x, y in EYES]
    face = {"left": (MIDDLE[0] + left) / SIZE[0], "top": (MIDDLE[1] + top) / SIZE[1], "width": (right - left) / SIZE[0],
            "height": (bottom - top) / SIZE[1], "confidence": 0.9, "points": eyes}
    return f"{{faces: () => [{json.dumps(face)}], facePoints: () => ({{score: 9, points: {json.dumps(places)}}})}}"


def box(place, reach):
    x, y = MIDDLE[0] + place[0], MIDDLE[1] + place[1]
    return (x - reach, y - reach, x + reach, y + reach)


def drawn_face():
    image = Image.new("RGB", SIZE, WALL)
    draw = ImageDraw.Draw(image)
    draw.ellipse((MIDDLE[0] - 270, MIDDLE[1] - 360, MIDDLE[0] + 270, MIDDLE[1] + 360), fill=SKIN)
    # Uneven skin on the forehead, and a wrinkle below it.
    random.seed(4)
    for _ in range(500):
        x, y, change = random.randint(-120, 120), random.randint(-300, -220), random.randint(-9, 9)
        draw.ellipse(box((x, y), 6), fill=tuple(value + change for value in SKIN))
    draw.line((MIDDLE[0] - 110, MIDDLE[1] - 180, MIDDLE[0] + 110, MIDDLE[1] - 180), fill=(170, 128, 106), width=5)
    for eye in EYES:
        x, y = MIDDLE[0] + eye[0], MIDDLE[1] + eye[1]
        draw.ellipse((x - 54, y - 24, x + 54, y + 24), fill=(235, 235, 232))
        draw.ellipse(box(eye, 20), fill=(84, 60, 44))
        draw.ellipse(box(eye, 12), fill=(210, 40, 44))
    draw.ellipse(box(SPOT, 9), fill=(172, 122, 98))
    draw.ellipse(box(MOLE, 9), fill=(70, 44, 36))
    draw.ellipse((MIDDLE[0] - 80, MIDDLE[1] + 154, MIDDLE[0] + 80, MIDDLE[1] + 206), fill=(178, 92, 92))
    return image


def upload(image):
    with BytesIO() as stream:
        image.save(stream, "PNG")
        return {"name": "face.png", "mimeType": "image/png", "buffer": stream.getvalue()}


def open_page(browser, url, answers=None, delay=0, detection=False):
    page = browser.new_page(**PHONE)
    page.add_init_script("localStorage.setItem('ai-photo-coach-choices', '{\"camera\": {\"detection\": %s}}')" % str(detection).lower())
    if answers:
        page.add_init_script(simulated_detector(answers) + f"window.detectorDelay = {delay};")
    errors = record_errors(page)
    assert page.goto(url).ok
    page.keyboard.press("Escape")
    return page, errors


def choose(page, file):
    page.locator("#photo-input").set_input_files(file)
    expect(page.locator("#save")).to_be_enabled(timeout=20_000)
    open_tool(page, "顔")


def open_part(page, name):
    page.locator("#face-parts").get_by_text(name).click()


def set_amount(page, name, key="End"):
    open_part(page, name)
    page.locator("#face-amount").press(key)


def undo(page):
    page.get_by_role("button", name="顔の補正をすべて戻す").click()


def saved(page):
    with Image.open(download(page, "JPEGを保存")) as photo:
        return photo.convert("RGB")


def mean(image, area):
    return ImageStat.Stat(image.crop(area)).mean


def count(image, area, accepts):
    part = image.crop([int(edge) for edge in area])
    data = part.tobytes()
    return sum(accepts(*data[i:i + 3]) for i in range(0, len(data), 3))


def check_corrections(browser, url):
    page, errors = open_page(browser, url, found_face(), delay=400)
    choose(page, upload(drawn_face()))
    status = page.locator("#face-status")
    expect(status).to_contain_text("約20 MB")
    original_file = download(page, "JPEGを保存").read_bytes()
    original = saved(page)
    # With automatic detection off, opening the tool loads nothing. The first correction does.
    assert page.evaluate("window.createdWorkers") == 0
    set_amount(page, "美肌")
    expect(status).to_have_text("顔を探しています。")
    expect(status).to_have_text("顔を整えました。")
    assert page.evaluate("[window.createdWorkers, window.openWorkers]") == [1, 0]

    forehead = (450, 420, 630, 460)
    smooth = saved(page)
    before, after = (ImageStat.Stat(image.convert("L").crop(forehead)).stddev[0] for image in (original, smooth))
    assert after < before * 0.6, (before, after)
    # The eyes and everything around the face stay as they were.
    for area in (box(EYES[0], 14), (0, 0, 200, 1440), (100, 1200, 980, 1440)):
        assert all(abs(a - b) < 1.5 for a, b in zip(mean(original, area), mean(smooth, area))), area
    expect(page.locator("#face-parts label").first).to_contain_text("100")
    undo(page)
    expect(page.locator("#reset-face")).to_be_disabled()
    assert download(page, "JPEGを保存").read_bytes() == original_file

    wrinkle = (480, 519, 600, 522)
    set_amount(page, "シワ")
    lifted = mean(saved(page), wrinkle)[1] - mean(original, wrinkle)[1]
    assert lifted > 20, lifted
    undo(page)

    open_part(page, "シミ")
    page.get_by_label("シミ・ニキビを消す").check(force=True)
    cleaned = saved(page)
    assert abs(mean(cleaned, box(SPOT, 5))[1] - SKIN[1]) < 8, mean(cleaned, box(SPOT, 5))
    assert mean(cleaned, box(MOLE, 5))[1] < 60, "A mole is part of the face"
    undo(page)
    expect(page.get_by_label("シミ・ニキビを消す")).not_to_be_checked()

    open_part(page, "赤目")
    page.get_by_label("赤目を直す").check(force=True)
    fixed = saved(page)
    for eye in EYES:
        red, green, blue = mean(fixed, box(eye, 6))
        assert max(red, green, blue) < 70 and abs(red - green) < 14, (red, green, blue)
    undo(page)

    def eye_size(image):
        return count(image, box(EYES[0], 70), lambda red, green, blue: min(red, green, blue) > 215)

    set_amount(page, "目の大きさ")
    assert eye_size(saved(page)) > eye_size(original) * 1.3, (eye_size(saved(page)), eye_size(original))
    undo(page)

    def width(image, height):
        row = MIDDLE[1] + height
        return count(image, (0, row, SIZE[0], row + 1), lambda red, green, blue: red > blue + 30)

    set_amount(page, "小顔")
    slim = saved(page)
    assert width(slim, 140) < width(original, 140) * 0.95, (width(slim, 140), width(original, 140))
    # The temples come in too, less than the cheeks, and the top of the forehead stays.
    share = {height: width(slim, height) / width(original, height) for height in (-320, -120, -20, 140)}
    assert share[-320] > 0.99 and share[140] - 0.01 < share[-20] < share[-120] < 0.975, share
    # The chin comes up a little as well.
    def chin(image):
        return count(image, (MIDDLE[0], MIDDLE[1] + 250, MIDDLE[0] + 1, SIZE[1]), lambda red, green, blue: red > blue + 30)

    assert 20 <= chin(original) - chin(slim) <= 45, (chin(original), chin(slim))
    # The eyes keep their shape.
    assert abs(eye_size(slim) / eye_size(original) - 1) < 0.06, (eye_size(slim), eye_size(original))
    assert abs(slim.getpixel((5, 840))[2] - WALL[2]) < 4

    # Corrections work together with the finish and the level, and in the size of the original.
    open_tool(page, "補正")
    page.locator("#looks").get_by_text("HDR風", exact=True).click()
    page.locator("#straighten").evaluate("slider => { slider.value = '3'; slider.dispatchEvent(new Event('input')); }")
    select_format(page, "original")
    check_jpeg(download(page, "JPEGを保存"), SIZE)

    # A new photo starts as it is.
    choose(page, upload(drawn_face()))
    expect(page.locator("#reset-face")).to_be_disabled()
    assert not errors, errors
    page.close()


def check_messages(browser, url):
    page, _ = open_page(browser, url, "{faces: () => []}")
    choose(page, upload(drawn_face()))
    before = download(page, "JPEGを保存").read_bytes()
    set_amount(page, "美肌")
    expect(page.locator("#face-status")).to_contain_text("顔が見つかりませんでした")
    assert download(page, "JPEGを保存").read_bytes() == before
    page.close()

    # After a failure, the next change tries again.
    page, _ = open_page(browser, url, "{faces: () => { if (!window.online) return null; return []; }}")
    page.evaluate("window.online = false")
    choose(page, upload(drawn_face()))
    set_amount(page, "美肌")
    expect(page.locator("#face-status")).to_contain_text("顔を調べられませんでした")
    page.evaluate("window.online = true")
    set_amount(page, "シワ")
    expect(page.locator("#face-status")).to_contain_text("顔が見つかりませんでした")
    page.close()


def check_waiting(browser, url):
    """With automatic detection on, the look starts with the tool. A moving slider draws once per frame at most."""
    page, errors = open_page(browser, url, found_face(), delay=500, detection=True)
    choose(page, upload(drawn_face()))
    frame, status = page.locator(".preview-frame"), page.locator("#face-status")
    expect(status).to_have_text("顔を探しています。")
    expect(frame).to_have_attribute("data-working", "")
    expect(status).to_contain_text("顔を見つけました")
    expect(frame).not_to_have_attribute("data-working", "")
    # Finding a face changes nothing about the picture, and it stays ready to save.
    expect(page.locator("#save")).to_be_enabled()
    draws = page.evaluate("""async () => {
        const wait = (time) => new Promise((resolve) => { setTimeout(resolve, time); });
        const slider = document.querySelector("#face-amount");
        const sizes = [];
        const {patches} = faceRetouch;
        faceRetouch.patches = (...args) => {
            const result = patches(...args);
            sizes.push(Math.max(result[0].canvas.width, result[0].canvas.height));
            return result;
        };
        for (let value = 5; value <= 100; value += 5) {
            slider.value = value;
            slider.dispatchEvent(new Event("input"));
        }
        const waits = document.querySelector("#save").disabled;
        const shown = document.querySelector("#face-value").value;
        await wait(1500);
        return {sizes, waits, shown};
    }""")
    assert draws["waits"] and draws["shown"] == "100%", draws
    assert len(draws["sizes"]) == 2 and draws["sizes"][0] <= 800 < draws["sizes"][1], draws
    assert not errors, errors
    page.close()


def check_rows(browser, url):
    """Buttons keep their size and scroll sideways, and the chosen one comes into view."""
    page, _ = open_page(browser, url, "{}")
    photo = upload(drawn_face().resize((270, 360)))
    for width in (320, 375, 390, 430):
        page.set_viewport_size({"width": width, "height": 700})
        choose(page, photo)
        for selector, first, last in (("#tool-tabs", "写真", "提案"), ("#face-parts .button-row", "美肌", "小顔")):
            row = page.locator(selector)
            buttons = row.locator("button:visible, label")
            assert row.evaluate("row => row.scrollWidth > row.clientWidth"), (width, selector)
            assert all(button.bounding_box()["width"] >= 50 for button in buttons.all()), (width, selector)
            for name, scrolled in ((last, True), (first, False)):
                button = buttons.filter(has_text=name).first
                button.click()
                place = button.bounding_box()
                assert place["x"] >= 0 and place["x"] + place["width"] <= width, (width, name, place)
                assert row.evaluate("row => row.scrollLeft > 0") == scrolled, (width, name)
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
            open_tool(page, "顔")
    page.close()


def check_real_face(browser, url):
    """The real models find the person in a photo, and only the face changes."""
    page, errors = open_page(browser, url)
    choose(page, str(PHOTO))
    select_format(page, "original")
    open_tool(page, "顔")
    original = saved(page)
    set_amount(page, "美肌")
    expect(page.locator("#face-status")).to_have_text("顔を整えました。", timeout=50000)
    changed = saved(page)
    [points] = page.evaluate("faceFinder.faces(singleSource).map((face) => [10, 33, 263, 152].map((i) => [face[i].x, face[i].y]))")
    top, right_eye, left_eye, chin = points
    assert top[1] < right_eye[1] < chin[1] and right_eye[0] < left_eye[0], points
    assert chin[1] < original.height * 0.5, points
    lower = (0, original.height * 3 // 5, original.width, original.height)
    assert all(abs(a - b) < 0.2 for a, b in zip(mean(original, lower), mean(changed, lower)))
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    args = parse_arguments(__doc__, "chromium")
    with open_browser(args.browser) as browser:
        check_corrections(browser, args.url)
        check_messages(browser, args.url)
        check_waiting(browser, args.url)
        check_rows(browser, args.url)
        if args.browser == "chromium":
            check_real_face(browser, args.url)
    print(f"{args.browser}: face corrections, messages, scrolling rows and exports passed.")
