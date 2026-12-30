"""Check the closer look at a saved photo: what it measures, what it suggests, and what a retake changes."""
from base64 import b64encode
from io import BytesIO
from math import sin
import random

from PIL import Image, ImageDraw, ImageFilter
from playwright.sync_api import expect

from browser_support import (
    PHONE, canvas_camera, download, open_browser, open_camera, open_tool, parse_arguments, record_errors, select_format,
    simulated_detector, start_camera,
)


# Only detector results are simulated.
SIMULATED_DETECTOR = """
    window.testSubjects = [];
    window.testOutline = undefined;
    window.testGuesses = [];
    window.testLooks = [];
    window.photoLooks = 0;
    window.closerLooks = 0;
    window.testBlur = null;
    window.blurLooks = 0;
""" + simulated_detector("""{
    frame: ({outline, waitsForModels, findsGuesses}) => {
        if (waitsForModels) {
            window.photoOutline = outline;
            window.photoLooks += 1;
        }
        // In automatic mode, only a look at the whole photo asks for an outline.
        const closer = waitsForModels && findsGuesses && !outline;
        if (closer) return window.testLooks[window.closerLooks++] ?? {};
        return {subjects: window.testSubjects, guesses: window.testGuesses, outline: window.testOutline};
    },
    blur: ({luma, width, height}) => {
        if (luma.length !== width * height) throw new Error("Wrong size");
        window.blurLooks += 1;
        return window.testBlur;
    },
}""")
PERSON = {"left": 0.3, "top": 0.2, "width": 0.4, "height": 0.6, "kind": "person", "confidence": 0.9}


def street(size=(1200, 900), brightness=1.0):
    """Buildings with windows: level and upright lines, and plenty of fine detail."""
    image = Image.new("RGB", size, "#a9bccb")
    drawing = ImageDraw.Draw(image)
    colors = random.Random(4)
    for left in range(0, size[0], 150):
        drawing.rectangle((left, 200, left + 138, size[1] - 150), fill=(150 + colors.randrange(60), 120, 90))
        for top in range(230, size[1] - 200, 70):
            for window in (left + 20, left + 80):
                drawing.rectangle((window, top, window + 35, top + 40), fill="#24303a")
    drawing.rectangle((0, size[1] - 150, size[0], size[1]), fill="#55585a")
    return image.point(lambda value: round(value * brightness))


def leaning(degrees):
    """Lean the scene clockwise and leave out the empty corners."""
    turned = street((1600, 1200)).rotate(-degrees, Image.Resampling.BICUBIC)
    return turned.crop((200, 150, 1400, 1050))


def tiles(count=250):
    """Shapes with edges facing every way."""
    image = Image.new("RGB", (1200, 900), "#a9bccb")
    drawing = ImageDraw.Draw(image)
    shapes = random.Random(3)
    for _ in range(count):
        x, y, reach = shapes.randrange(1200), shapes.randrange(900), shapes.randrange(40, 120)
        corners = [(x + shapes.randrange(-reach, reach), y + shapes.randrange(-reach, reach)) for _ in range(3)]
        drawing.polygon(corners, fill=(shapes.randrange(256), shapes.randrange(256), shapes.randrange(256)))
    return image


def stripes():
    """A sharp striped surface under uneven light."""
    image = Image.new("RGB", (1200, 900))
    drawing = ImageDraw.Draw(image)
    for y in range(900):
        drawing.line((0, y, 1200, y), fill=(200, 180, 150) if y // 15 % 2 else (90, 70, 50))
    return Image.blend(image, Image.radial_gradient("L").resize(image.size).convert("RGB"), 0.4)


def pencil():
    """One sharp, simple thing with a soft shadow on a plain table."""
    image = Image.new("RGB", (1200, 900), "#d8d4cc")
    ImageDraw.Draw(image).line((180, 640, 1020, 330), fill="#8d8a84", width=60)
    image = image.filter(ImageFilter.GaussianBlur(14))
    ImageDraw.Draw(image).line((160, 580, 1000, 270), fill="#3a3a3a", width=44)
    return image


def moved(image, path, steps=24):
    """What a camera records while it moves along a straight path."""
    total = image
    for step in range(1, steps):
        offset = [-side * step / steps for side in path]
        shifted = image.transform(image.size, Image.Transform.AFFINE, (1, 0, offset[0], 0, 1, offset[1]), Image.Resampling.BILINEAR)
        total = Image.blend(total, shifted, 1 / (step + 1))
    return total


def hill():
    image = Image.new("RGB", (1200, 900), "#9fc4e8")
    drawing = ImageDraw.Draw(image)
    # A real ridge is never straight. One that is cannot be told from a horizon.
    ridge = [(x, 520 - 260 * (x / 1200) ** 2 - 18 * sin(x / 70)) for x in range(0, 1201, 20)]
    drawing.polygon([*ridge, (1200, 900), (0, 900)], fill="#4d7a3c")
    spots = random.Random(2)
    for _ in range(900):
        x, y = spots.randrange(1200), spots.randrange(520, 900)
        drawing.line((x, y, x + spots.randrange(-9, 9), y - 14), fill="#2f5426", width=2)
    return image


def night():
    image = Image.new("RGB", (1200, 900), "#06080d")
    drawing = ImageDraw.Draw(image)
    lights = random.Random(5)
    for _ in range(140):
        x, y = lights.randrange(1200), lights.randrange(300, 800)
        drawing.ellipse((x, y, x + 12, y + 12), fill="#ffe7ae")
    return image


def upload(name, image):
    with BytesIO() as output:
        image.save(output, format="JPEG", quality=95)
        return {"name": f"{name}.jpg", "mimeType": "image/jpeg", "buffer": output.getvalue()}


def check_conditions(page):
    """When the suggestions that need the saved photo appear, find nothing to improve, or cannot tell."""
    page.evaluate("""() => {
        window.testPhoto = ({subject, whole, light, scene, ...rest} = {}) => {
            const main = {left: 0.3, top: 0.2, width: 0.4, height: 0.6, kind: "person", ...subject};
            const size = {width: 1200, height: 900};
            const view = rest.view ?? wholePhoto;
            return {
                size, view, ratio: 0.75, angle: 0, lean: 0, stray: null, ...rest,
                whole: {main, brightest: 240, sharpest: 0.8, subjectSharpest: 0.75, streaks: 1.2, blur: null, ...whole},
                scene: {subject: withinArea(main, view), light: {mean: 120, ...light}, comparison: {highlights: 60, around: 40}, exposureChanged: false, ...scene},
            };
        };
        window.middle = {left: 0.21875, top: 0, width: 0.5625, height: 1};
    }""")
    cases = {
        "outsideFrame": (
            ["{view: middle, subject: {left: 0.05}}"],
            ["{view: middle}", "{}", "{view: middle, subject: {left: 0.21, width: 0.4}}"],
            ["{view: middle, subject: {left: 0}}", "{whole: {main: null}}"],
        ),
        "shake": (
            ["{whole: {sharpest: 0.4}}", "{whole: {streaks: 0.7}}", "{whole: {sharpest: null, streaks: 0.7}}",
             "{whole: {blur: 0.2}}", "{whole: {sharpest: null, blur: 0.2}}"],
            ["{}", "{whole: {sharpest: 0.55}}", "{whole: {streaks: 1}}", "{whole: {streaks: null}}", "{whole: {blur: -0.2}}"],
            ["{whole: {sharpest: null}}", "{whole: {sharpest: null, blur: -0.2}}"],
        ),
        "focus": (
            ["{whole: {subjectSharpest: 0.4}}"], ["{}", "{whole: {sharpest: 0.6, subjectSharpest: 0.45}}"],
            ["{whole: {subjectSharpest: null}}"],
        ),
        "tilt": (["{lean: 3}", "{lean: -8}"], ["{}", "{lean: 1.5}"], ["{lean: null}", "{lean: 14}"]),
        "dark": (
            ["{light: {mean: 40}, whole: {brightest: 110}}"], ["{}"],
            ["{light: {mean: 40}}", "{light: {mean: 5}, whole: {brightest: 20}}",
             "{light: {mean: 40}, whole: {brightest: 110, main: null}}",
             "{light: {mean: 40}, whole: {brightest: 110}, scene: {comparison: {highlights: 15, around: 60}}}",
             "{light: {mean: 40}, whole: {brightest: 110}, scene: {exposureChanged: true}}"],
        ),
        "stray": (["{stray: {left: 0.9, top: 0.3, width: 0.1, height: 0.3}}"], ["{}"], ["{scene: {subject: null}}"]),
    }
    assert set(cases) == set(page.evaluate("Object.keys(photoSuggestions)"))
    judge = "([name, photo]) => photoSuggestions[name].when(testPhoto(eval(`(${photo})`)))"
    for name, (shown, fine, unknown) in cases.items():
        for photo in shown:
            assert page.evaluate(judge, [name, photo]) >= 0.7, (name, photo)
        for photo in fine:
            assert page.evaluate(judge, [name, photo]) == 0, (name, photo)
        for photo in unknown:
            assert page.evaluate(judge, [name, photo]) is None, (name, photo)

    # In a photo chosen later, a group is cut by mistake only when exactly one end is.
    deliberate = page.evaluate("""() => [[0, 0.7], [0.03, 0.7], [0, 1]].map(([left, width]) =>
        isDeliberate("groupEdge", {subject: {left, width, top: 0.2, height: 0.8, people: 3}, light: {}}, {guided: false}))""")
    assert deliberate == [False, True, True], deliberate
    # A silhouette is kept as it is, unless the camera was guiding that photo.
    assert page.evaluate("""[false, true].map((guided) =>
        isDeliberate("shade", {subject: {left: 0.3, width: 0.3, top: 0.2, height: 0.8}, light: {}}, {guided}))""") == [True, False]


def check_ties(page):
    """Which subject a photo is about when two are equally likely."""
    settle = """(subjects) => {
        const main = mainSubject(settleTie(subjects), "auto");
        return main && [main.kind, main.left, main.top, main.width, main.height].map((value) => value.toFixed?.(2) ?? value);
    }"""
    horse = {"left": 0.3, "top": 0.4, "width": 0.4, "height": 0.4, "kind": "animal", "confidence": 0.7}
    rider = {"left": 0.4, "top": 0.2, "width": 0.15, "height": 0.4, "kind": "person", "confidence": 0.75}
    foal = {**horse, "left": 0.75, "width": 0.15, "height": 0.2, "confidence": 0.75}
    both = ["animal", "0.30", "0.20", "0.40", "0.60"]
    larger = ["animal", "0.30", "0.40", "0.40", "0.40"]
    for subjects, expected in (
        ([horse, rider], both), ([horse, {**rider, "left": 0.05}], None), ([horse, {**rider, "width": 0.05, "height": 0.2, "top": 0.3}], None),
        ([horse, foal], larger), ([horse, {**foal, "left": 0.7, "height": 0.4, "width": 0.3}], ["animal", "0.30", "0.40", "0.70", "0.40"]),
        ([{**horse, "left": 0}, foal], ["animal", "0.00", "0.40", "0.40", "0.40"]),
        ([horse, {**foal, "kind": "vehicle"}], None), ([horse], larger),
    ):
        assert page.evaluate(settle, subjects) == expected, (subjects, expected)
    # The smaller person was a rival for the main subject, and turning away would still push them out of the picture.
    adult = {**PERSON, "left": 0.45, "top": 0.15, "width": 0.4, "height": 0.8, "confidence": 0.7}
    child = {**PERSON, "left": 0.2, "top": 0.5, "width": 0.17, "height": 0.42, "confidence": 0.88}
    left, company = page.evaluate("""(subjects) => {
        const settled = settleTie(subjects);
        const main = withCompany(mainSubject(settled, "auto"), settled);
        return [main.left, main.company];
    }""", [adult, child])
    assert left == 0.45 and company == {"left": True, "right": False, "above": False, "below": False}, (left, company)


def check_measurements(page):
    measure = """async (data) => {
        const image = new Image();
        image.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (byte) => byte.charCodeAt(0))]));
        await image.decode();
        const canvas = document.createElement("canvas");
        const read = (longest) => {
            Object.assign(canvas, limitedSize(image.naturalWidth, image.naturalHeight, longest));
            const drawing = canvas.getContext("2d");
            drawing.drawImage(image, 0, 0, canvas.width, canvas.height);
            return [lumaValues(drawing.getImageData(0, 0, canvas.width, canvas.height).data), canvas.width, canvas.height];
        };
        const full = read(1024);
        return {sharpest: sharpestPart(measureSharpness(...full)), streaks: measureStreaks(...full), lean: measureLean(...read(512))};
    }"""
    read = lambda image: page.evaluate(measure, b64encode(upload("photo", image)["buffer"]).decode("ascii"))
    for degrees in (0, 4, -6):
        lean = read(leaning(degrees))["lean"]
        assert lean is not None and abs(lean - degrees) <= 0.75, (degrees, lean)
    assert read(hill())["lean"] is None, "A slope must not count as a tilted photo"
    assert read(street())["sharpest"] > 0.65
    assert read(street().filter(ImageFilter.GaussianBlur(4)))["sharpest"] < 0.4
    # A soft background with one sharp area is a normal choice.
    soft = street().filter(ImageFilter.GaussianBlur(8))
    soft.paste(street().crop((400, 250, 800, 750)), (400, 250))
    assert read(soft)["sharpest"] > 0.6
    blank = read(Image.new("RGB", (900, 900), "#777"))
    assert blank["sharpest"] is None and blank["streaks"] is None

    # A moving camera leaves edges along its path sharp, so only the comparison of directions finds it.
    assert read(tiles())["streaks"] >= 1
    for path in ((14, 0), (0, 14), (10, 10), (13, -5)):
        shaken = read(moved(tiles(), path))
        assert shaken["streaks"] < 1 and shaken["sharpest"] > 0.5, (path, shaken)
    # After a long movement, few edges across the path are clear enough to count at full size.
    assert read(tiles(25))["streaks"] >= 1
    for path in ((40, 0), (0, 40), (28, 28)):
        streaks = read(moved(tiles(25), path, steps=48))["streaks"]
        assert streaks is not None and streaks < 1, (path, streaks)
    assert read(tiles().filter(ImageFilter.GaussianBlur(4)))["streaks"] >= 1, "A soft photo has no direction"
    for still in (stripes(), pencil()):
        streaks = read(still)["streaks"]
        assert streaks is None or streaks >= 1, "Few edges in one direction do not mean that the camera moved"
    # A still camera with something passing by, or a camera that follows its subject.
    passing = moved(tiles(), (14, 0))
    passing.paste(tiles().crop((400, 250, 800, 750)), (400, 250))
    assert read(passing)["streaks"] >= 1


def check_chosen_photo(browser, url):
    """A chosen photo is checked on request, and a suggested value only reaches the controls."""
    page = browser.new_page(**PHONE)
    errors = record_errors(page)
    page.add_init_script(SIMULATED_DETECTOR)
    page.goto(url)
    page.keyboard.press("Escape")
    findings = page.locator("#advice-list")
    status = page.locator("#advice-status")
    check = page.get_by_role("button", name="この写真を調べる")

    def choose(image, subjects=()):
        page.evaluate("subjects => { window.testSubjects = subjects; }", list(subjects))
        page.locator("#photo-input").set_input_files(upload("photo", image))
        expect(page.get_by_role("button", name="JPEGを保存")).to_be_enabled()
        open_tool(page, "提案")
        assert page.evaluate("window.openWorkers") == 0, "Nothing may load before the person asks"
        check.click()

    # The subject is in the photo, but the 3:4 frame cuts it.
    choose(street(), [{**PERSON, "left": 0.07, "width": 0.3}])
    expect(findings).to_contain_text("この写真のまま直せること")
    expect(findings).to_contain_text("枠をずらすと入ります")
    expect(check).to_be_hidden()
    before = page.locator("#preview").evaluate("canvas => canvas.toDataURL()")
    findings.get_by_role("button", name="枠をずらす").click()
    expect(page.locator("#tool-framing")).to_be_visible()
    assert float(page.locator("#position").input_value()) < 25
    expect(page.locator("#status")).to_contain_text("提案の値を入れました")
    assert page.locator("#preview").evaluate("canvas => canvas.toDataURL()") != before
    open_tool(page, "提案")
    expect(findings).not_to_contain_text("枠をずらす")
    select_format(page, "original")
    open_tool(page, "提案")
    expect(findings).not_to_contain_text("枠")
    select_format(page, "feed")

    # A subject wider than the frame needs a margin instead.
    choose(street(), [{**PERSON, "left": 0.1, "width": 0.8}])
    findings.get_by_role("button", name="全体を残す").click()
    expect(page.locator('#framing input[value="contain"]')).to_be_checked()

    choose(leaning(4))
    findings.get_by_role("button", name="水平を直す").click()
    assert abs(float(page.locator("#straighten").input_value()) + 4) <= 0.75
    open_tool(page, "提案")
    expect(status).to_have_text("気になる点は見つかりませんでした。")
    open_tool(page, "水平")
    page.get_by_role("button", name="水平を元に戻す").click()
    open_tool(page, "提案")
    expect(findings).to_contain_text("少し傾いています")

    choose(street(brightness=0.3), [PERSON])
    findings.get_by_role("button", name="明るくする").click()
    assert 5 <= int(page.locator("#brightness").input_value()) <= 30
    for intended in (night(), hill()):
        choose(intended)
        expect(status).to_have_text("気になる点は見つかりませんでした。")
        expect(findings).to_be_empty()
    # Only a dark photo gets the look that finds blur the edges do not show.
    for image, looks in ((street(), 0), (street(brightness=0.3), 1)):
        page.evaluate("() => { window.testBlur = 0.5; window.blurLooks = 0; }")
        choose(image)
        if looks:
            expect(findings).to_contain_text("全体がぼけているか、ぶれています")
        else:
            expect(status).to_have_text("気になる点は見つかりませんでした。")
        assert page.evaluate("window.blurLooks") == looks
    page.evaluate("() => { window.testBlur = null; }")
    # Close pictures cut the subject on purpose, and a small one can show the place.
    for subject in ({"left": 0.25, "top": 0, "width": 0.5, "height": 1, "kind": "animal"},
                    {"left": 0.4, "top": 0.4, "width": 0.1, "height": 0.2}):
        choose(street(), [{**PERSON, **subject}])
        expect(status).to_have_text("気になる点は見つかりませんでした。")
    choose(street(), [{**PERSON, "left": 0.45, "top": 0, "width": 0.15, "kind": "vehicle"}])
    expect(findings).to_contain_text("枠の端にあります")

    def expect_found(found):
        if found:
            expect(findings).to_contain_text("枠をずらすと入ります")
        else:
            expect(status).to_have_text("気になる点は見つかりませんでした。")

    # A small subject the first look was unsure of counts only when one closer look is certain and the other agrees.
    guess = {**PERSON, "left": 0.12, "top": 0.4, "width": 0.12, "height": 0.2, "confidence": 0.3}
    wide = {**PERSON, "left": 0.32, "top": 0.3, "width": 0.32, "height": 0.4}
    near = {**PERSON, "left": 0.25, "top": 0.19, "width": 0.5, "height": 0.62}
    speck = {**guess, "width": 0.03, "height": 0.05}
    certain = lambda subject: {"subjects": [subject], "guesses": [subject]}
    unsure = lambda subject: {"guesses": [subject]}
    for guesses, looks, count, found in (
        ([guess], [certain(wide), certain(near)], 2, True), ([guess], [certain(wide), unsure(near)], 2, True),
        ([guess], [unsure(wide), certain(near)], 2, True), ([guess], [unsure(wide), unsure(near)], 2, False),
        ([guess], [certain(wide), {}], 2, False), ([guess], [{}, certain(near)], 1, False),
        ([guess], [certain({**wide, "kind": "animal"})], 1, False),
        ([guess, {**guess, "left": 0.13}], [certain(wide), certain(near)], 2, True),
        ([speck], [certain(wide)], 0, False), ([{**guess, "left": 0}], [certain(wide)], 0, False),
        ([{**guess, "kind": "food"}], [certain(wide)], 0, False),
    ):
        page.evaluate("([guesses, looks]) => Object.assign(window, {testGuesses: guesses, testLooks: looks, closerLooks: 0})", [guesses, looks])
        choose(street())
        expect_found(found)
        assert page.evaluate("window.closerLooks") == count, (guesses, looks)
    page.evaluate("window.testGuesses = []")

    # One small subject gets a closer look. A group of things does not, because the look could not improve its frame.
    cherry = {"left": 0.3, "top": 0.4, "width": 0.1, "height": 0.13, "kind": "food", "confidence": 0.6}
    for subjects, count in (([cherry], 2), ([cherry, {**cherry, "left": 0.5}], 1)):
        page.evaluate("window.photoLooks = 0")
        choose(street(), subjects)
        expect(status).not_to_have_text("写真を詳しく調べています。")
        assert page.evaluate("window.photoLooks") == count, subjects

    # Something small of no known kind counts when it stands out. Something large may be part of a view.
    small = {"left": 0.12, "top": 0.4, "width": 0.12, "height": 0.2}
    for outline, found in ((small, True), ({**small, "width": 0.6}, False), ({**small, "left": 0}, False)):
        page.evaluate("outline => { window.testOutline = outline; }", outline)
        choose(street())
        expect_found(found)
    page.evaluate("window.testOutline = undefined")

    choose(street().filter(ImageFilter.GaussianBlur(4)))
    expect(findings).to_contain_text("撮り直すと良くなること")
    expect(findings).to_contain_text("ぶれています")
    choose(moved(tiles(), (14, 0)))
    expect(findings).to_contain_text("カメラが動いて、全体がぶれています")
    assert page.evaluate("window.openWorkers") == 0, "The detector must close after each photo"
    assert not errors, errors
    page.close()


def check_retake(browser, url):
    """The result replaces the note, controls stay usable meanwhile, and a retake tells what changed."""
    page = browser.new_page(**PHONE)
    errors = record_errors(page)
    page.add_init_script(SIMULATED_DETECTOR + canvas_camera(1200, 900, """
        window.pictures ??= ["none", "blur(6px)"].map((filter) => {
            const [sharp, picture] = [0, 1].map(() => Object.assign(document.createElement("canvas"), {width: 1200, height: 900}));
            const tiles = sharp.getContext("2d");
            for (let x = 0; x < 30; x += 1) {
                for (let y = 0; y < 23; y += 1) {
                    tiles.fillStyle = ["#a9bccb", "#24303a", "#b98a5e"][(x * 7 + y * 5) % 3];
                    tiles.fillRect(x * 40, y * 40, 40, 40);
                }
            }
            const copy = picture.getContext("2d");
            copy.filter = filter;
            copy.drawImage(sharp, 0, 0);
            return picture;
        });
        drawing.drawImage(window.pictures[Number(Boolean(window.blurred))], 0, 0);
    """, interval=200))
    page.goto(url)
    open_camera(page)
    page.evaluate("window.blurred = true")
    page.evaluate("subjects => { window.testSubjects = subjects; }", [PERSON])
    start_camera(page)
    shutter = page.get_by_role("button", name="撮影する")
    expect(page.locator("#subject-frame")).to_be_visible()
    page.evaluate("window.detectorDelay = 1500")
    shutter.click()
    shot = page.get_by_role("dialog", name="撮った写真")
    progress = page.locator("#shot-progress")
    note = page.locator("#shot-note")
    expect(progress).to_have_text("写真を詳しく調べています。")
    assert page.evaluate("window.openWorkers") == 1, "The camera's detector is used again"
    for name in ("保存", "撮り直す", "調整する"):
        expect(shot.get_by_role("button", name=name)).to_be_enabled()
    download(page, "保存")
    expect(progress).to_have_text("写真を詳しく調べています。")
    expect(note).to_contain_text("ぶれています")
    expect(progress).to_be_hidden()
    assert page.evaluate("window.openWorkers") == 0
    page.evaluate("window.detectorDelay = 0")

    def retake():
        shot.get_by_role("button", name="撮り直す").click()
        expect(shutter).to_be_enabled()
        page.wait_for_timeout(300)
        shutter.click()
        expect(shot).to_be_visible()

    retake()
    expect(progress).to_have_text("前の写真と同じ点が残っています。")
    page.evaluate("window.blurred = false")
    retake()
    expect(progress).to_have_text("前の写真より良くなった点：はっきり写りました")
    expect(note).not_to_contain_text("ぶれています")

    # Retaking before the result is ready stops the work, and the camera gets its detector.
    page.evaluate("window.detectorDelay = 60000")
    retake()
    expect(progress).to_have_text("写真を詳しく調べています。")
    shot.get_by_role("button", name="撮り直す").click()
    expect(shutter).to_be_enabled()
    assert page.evaluate("window.openWorkers") == 1
    page.evaluate("window.detectorDelay = 0")
    page.get_by_role("button", name="撮り直しをやめる").click()
    expect(progress).not_to_have_text("写真を詳しく調べています。")
    assert page.evaluate("window.openWorkers") == 0

    # The same while the photo is still being measured: only the camera opens a detector.
    created = page.evaluate("""async () => {
        const measure = window.measureStreaks;
        const measuring = new Promise((resolve) => {
            window.measureStreaks = (...values) => { resolve(); return measure(...values); };
        });
        document.querySelector("#shot-retake").click();
        const shutter = document.querySelector("#shutter");
        while (shutter.disabled) await new Promise((resolve) => { setTimeout(resolve, 50); });
        shutter.click();
        await measuring;
        window.measureStreaks = measure;
        const before = window.createdWorkers;
        document.querySelector("#shot-retake").click();
        await new Promise((resolve) => { setTimeout(resolve, 1000); });
        return window.createdWorkers - before;
    }""")
    assert created == 1, created
    page.get_by_role("button", name="撮り直しをやめる").click()
    expect(progress).not_to_have_text("写真を詳しく調べています。")

    # Moving the frame of this photo changes its own result, not what the photo before it was told.
    shot.get_by_role("button", name="調整する").click()
    select_format(page, "original")
    select_format(page, "feed")
    page.locator("#feed-formats").get_by_text("1:1", exact=True).click()
    framings = """() => [singleSource, singleSource.take.previous].map((source) => {
        const {fit, position} = settings(source);
        return [fit, position];
    })"""
    page.evaluate("changeFraming({fit: 'cover', position: 0})")
    assert page.evaluate(framings) == [["cover", 0], ["cover", 50]]

    # The large picture follows changes made while it was closed.
    page.evaluate("photoAdjustments.suggest({brightness: 30})")
    page.get_by_role("button", name="撮った写真の確認に戻る").click()
    expect(shot).to_be_visible()
    same = page.evaluate("""() => {
        const [first, second] = ["#preview", "#shot-picture"].map((name) => samplePixels(document.querySelector(name), 8));
        return first.every((value, index) => Math.abs(value - second[index]) <= 3);
    }""")
    assert same, "The reviewed picture is out of date"

    # An object without a known kind is found again in the photo, where the person tapped it.
    page.evaluate("""() => {
        window.testSubjects = [];
        window.testOutline = {left: 0.3, top: 0.3, width: 0.4, height: 0.4, point: {x: 0.5, y: 0.5}};
    }""")
    shot.get_by_role("button", name="調整する").click()
    open_camera(page)
    page.locator("#subject-mode").get_by_text("モノ撮り", exact=True).click()
    start_camera(page)
    page.get_by_role("button", name="モノ撮りの目印を置く").press("Enter")
    expect(page.locator("#subject-frame")).to_have_attribute("data-label", "主役")
    shutter.click()
    expect(shot).to_be_visible()
    expect(progress).not_to_have_text("写真を詳しく調べています。")
    assert page.evaluate("window.photoOutline") == {"point": {"x": 0.5, "y": 0.5}}
    assert page.evaluate("window.openWorkers") == 0
    assert not errors, errors
    page.close()


def main():
    args = parse_arguments(__doc__)
    with open_browser() as browser:
        page = browser.new_page()
        errors = record_errors(page)
        assert page.goto(args.url).ok
        check_conditions(page)
        check_ties(page)
        check_measurements(page)
        assert not errors, errors
        page.close()
        check_chosen_photo(browser, args.url)
        check_retake(browser, args.url)
    print("Passed: sharpness and tilt, suggestions for chosen and captured photos, values for the editor, and retakes.")


if __name__ == "__main__":
    main()
