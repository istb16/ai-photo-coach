"""Check live framing advice and crop decisions with controlled camera inputs."""
from zipfile import ZipFile

from PIL import Image
from playwright.sync_api import expect

from browser_support import (
    FIXTURES, PHONE, canvas_camera, check_jpeg, choose_composition, detected_face as face, download, load_photo,
    open_browser, open_camera, open_tool, parse_arguments, save_shot, select_format, set_camera_option,
    simulated_detector, start_camera,
)


def keep_controls(page):
    """Show the settings and restart their hide timer, so the steps that follow can use them."""
    page.evaluate("showCameraControls()")


def check_controls_hide(page):
    select_format(page, "feed")
    open_camera(page)
    start_camera(page)
    subjects = page.locator("#subject-mode")
    toggle = page.locator("#camera-controls-toggle")
    advice = page.locator("#camera-advice")
    shutter = page.get_by_role("button", name="撮影する")
    marker = page.locator("#object-marker")
    picker = page.locator("#object-picker")

    def expect_hidden():
        expect(subjects).to_be_hidden(timeout=6000)
        expect(page.get_by_role("button", name="詳細設定")).to_be_hidden()
        expect(toggle).to_have_attribute("aria-expanded", "false")
        for control in (advice, shutter, toggle, page.get_by_role("button", name="カメラを停止")):
            expect(control).to_be_visible()

    expect(subjects).to_be_visible()
    before = shutter.bounding_box()
    expect_hidden()
    assert shutter.bounding_box() == before
    # A hidden settings panel must act as part of the picture, except where the advice opens its guide.
    row = subjects.bounding_box()
    # A touch this close would snap to the link, so use an exact click.
    page.mouse.click(row["x"] + 4, row["y"] + row["height"] / 2)
    expect(subjects).to_be_visible()
    page.touchscreen.tap(195, 250)
    expect_hidden()
    toggle.tap()
    expect(toggle).to_have_attribute("aria-expanded", "true")

    subjects.get_by_text("モノ撮り", exact=True).tap()
    expect(toggle).to_have_text("モノ撮り")
    expect_hidden()
    picker.tap(position={"x": 100, "y": 140})
    expect(marker).to_be_visible()
    expect(subjects).to_be_visible()

    choose_composition(page, "右寄せ")
    expect_hidden()

    # Keyboard users keep the settings while focus is inside them.
    toggle.press("Enter")
    expect(subjects).to_be_visible()
    subjects.locator("[name=subject]:checked").focus()
    expect(subjects.locator("[name=subject]:checked")).to_be_focused()
    page.keyboard.press("ArrowLeft")
    page.wait_for_timeout(4600)
    expect(subjects).to_be_visible()
    shutter.focus()
    expect_hidden()

    toggle.tap()
    subjects.get_by_text("モノ撮り", exact=True).tap()
    choose_composition(page, "中央")
    subjects.get_by_text("料理", exact=True).tap()
    page.get_by_role("button", name="カメラを停止").click()
    page.wait_for_timeout(4600)
    expect(subjects).to_be_visible()
    page.get_by_role("button", name="写真の編集").click()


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


def check_genre_advice(page):
    advice = page.locator("#camera-advice")
    guides = page.locator("#composition-target")
    shutter = page.get_by_role("button", name="撮影する")
    overlay = page.locator("#subject-frame")

    def candidates(*subjects):
        page.evaluate("(subjects) => { window.testSubjects = subjects; }", subjects)

    person = {"left": 0.37, "top": 0.02, "width": 0.25, "height": 0.78, "kind": "person", "confidence": 0.95}
    plate = {"left": 0.24, "top": 0.01, "width": 0.52, "height": 0.58, "kind": "dish", "confidence": 0.85}
    phone = {"left": 0.61, "top": 0.25, "width": 0.18, "height": 0.45, "kind": "phone", "confidence": 0.88}
    candidates(person, phone)
    select_format(page, "story")
    open_camera(page)
    start_camera(page)
    keep_controls(page)
    page.locator("#subject-mode").get_by_text("人物", exact=True).click()
    expect(guides).to_have_attribute("data-guide", "full")
    expect(advice).to_contain_text("頭上と足元が入る")
    candidates({**person, "top": 0.1, "height": 0.89})
    expect(advice).to_contain_text("引きましょう")
    candidates({**person, "top": 0.14, "height": 0.65})
    expect(advice).to_contain_text("頭上と足元に余白")
    keep_controls(page)
    choose_composition(page, "上半身")
    expect(advice).to_contain_text("目元を上の線")
    keep_controls(page)
    choose_composition(page, "視線の先に余白")
    expect(advice).to_contain_text("視線の先に余白")
    expect(shutter).to_be_enabled()

    food = {**plate, "left": 0.41, "top": 0.3, "width": 0.18, "height": 0.18, "kind": "food"}
    candidates(plate, food)
    keep_controls(page)
    page.locator("#subject-mode").get_by_text("料理", exact=True).click()
    expect(advice).to_contain_text("枠の端にあります")
    expect(overlay).to_have_attribute("data-label", "食器")
    keep_controls(page)
    choose_composition(page, "高さ・断面")
    expect(advice).to_contain_text("もう少し近づいて")
    expect(overlay).to_have_attribute("data-label", "料理")

    candidates(phone)
    keep_controls(page)
    page.locator("#subject-mode").get_by_text("モノ撮り", exact=True).click()
    expect(advice).to_contain_text("カメラを少し右に")
    expect(overlay).to_have_attribute("data-label", "スマホ")
    keep_controls(page)
    choose_composition(page, "右寄せ")
    expect(advice).to_contain_text("左に余白")
    # Two of one kind get one frame. Two of different kinds are equally likely, so neither gets one.
    candidates(phone, {**phone, "left": 0.21})
    page.wait_for_function("() => !document.querySelector('#subject-frame').hidden"
                           " && parseFloat(document.querySelector('#subject-frame').style.width) > 50")
    candidates(phone, {**phone, "left": 0.21, "kind": "goods"})
    expect(overlay).to_be_hidden()
    page.wait_for_timeout(1500)
    expect(overlay).to_be_hidden()

    keep_controls(page)
    set_camera_option(page, "自動検出", False)
    expect(page.locator("#subject-mode")).to_be_visible()
    picker = page.get_by_role("button", name="モノ撮りの目印を置く")
    marker = page.locator("#object-marker")
    picker.tap(position={"x": 100, "y": 140})
    expect(marker).to_be_visible()
    expect(advice).to_contain_text("目印を見ながら")
    keep_controls(page)
    page.get_by_role("button", name="目印を解除").click()
    expect(marker).to_be_hidden()
    picker.press("Enter")
    expect(marker).to_be_visible()
    before = marker.evaluate("(element) => element.style.left")
    picker.press("ArrowRight")
    assert marker.evaluate("(element) => element.style.left") != before
    picker.press("Delete")
    expect(marker).to_be_hidden()
    shutter.click()
    check_jpeg(save_shot(page), (1080, 1920))

    # The same camera input is wider than a story or post. Auto guidance and the
    # manual marker both use the region that will be captured in each format.
    for mode, ratio in [("story", 9 / 16), ("feed", 3 / 4), ("original", 4 / 3)]:
        select_format(page, mode)
        open_camera(page)
        start_camera(page)
        _, _, width, height = page.evaluate("frameCrop()")
        assert abs(width / height - ratio) < 0.005, (mode, width, height)
        outer = page.locator("#camera-crop").bounding_box()
        picker_area = picker.bounding_box()
        assert abs(picker_area["width"] / picker_area["height"] - ratio) < 0.005, (mode, picker_area)
        assert abs(picker_area["width"] - outer["width"]) < 1, (mode, picker_area, outer)
        expect(marker).to_be_hidden()
        page.get_by_role("button", name="カメラを停止").click()
        page.get_by_role("button", name="写真の編集").click()


def check_face_advice(page):
    advice = page.locator("#camera-advice")
    person = {"left": 0.2, "top": 0.1, "width": 0.6, "height": 0.9, "kind": "person", "confidence": 0.95}
    everyone = {**person, "left": 0, "top": 0, "width": 1, "height": 1}

    def show(faces, subject=person):
        page.evaluate("([faces, subject]) => { window.testFaces = faces; window.testSubjects = [subject]; }",
                      [faces, subject])

    page.evaluate("window.darkFrame = false")
    show([])
    select_format(page, "feed")
    open_camera(page)
    set_camera_option(page, "自動検出", True)
    start_camera(page)
    keep_controls(page)
    page.locator("#subject-mode").get_by_text("人物", exact=True).click()
    choose_composition(page, "上半身")
    # A person seen from behind has no face, so the example for the composition stays.
    expect(advice).to_have_text("目元を上の線に近づけましょう")
    show([face(0.42, 0.45)])
    expect(advice).to_contain_text("少し下に向けましょう")
    show([face(0.42, 0.12)])
    expect(advice).to_contain_text("少し上に向けましょう")
    show([face(0.42, 0.25)])
    expect(advice).to_have_text("目元が上の線に合っています")
    show([face(0.42, 0.03)])
    expect(advice).to_contain_text("頭上が狭め")
    backlit = {"face": 45, "around": 180}
    show([face(0.42, 0.25, light=backlit)])
    expect(advice).to_contain_text("顔が暗め")
    # A darker face in ordinary light is not a lighting problem.
    show([face(0.42, 0.25, light={"face": 65, "around": 120})])
    expect(advice).to_have_text("目元が上の線に合っています")
    # Faces outside every person, such as posters or pets, and sideways faces are ignored.
    show([face(0.42, 0.45)], {**person, "left": 0, "width": 0.3})
    expect(advice).to_have_text("目元を上の線に近づけましょう")
    sideways = face(0.42, 0.45)
    for point in sideways["points"]:
        point["y"] = 0.55
    show([face(0.42, 0.25)])
    expect(advice).to_have_text("目元が上の線に合っています")
    show([sideways])
    expect(advice).to_have_text("目元を上の線に近づけましょう")

    keep_controls(page)
    choose_composition(page, "視線の先に余白")
    show([face(0.6, 0.25, turn=0.3)])
    expect(advice).to_have_text("顔の向く側を広く。少し右に向けましょう")
    show([face(0.24, 0.25, turn=-0.3)])
    expect(advice).to_have_text("顔の向く側を広く。少し左に向けましょう")
    show([face(0.24, 0.25, turn=0.3)])
    expect(advice).to_have_text("目元が上の線に合っています")

    # Several people: watch both ends, and ignore a much smaller passer-by.
    row = [face(left, 0.3, height=0.12) for left in (0.3, 0.45, 0.6)]
    show([face(0.02, 0.3, height=0.12), *row], everyone)
    expect(advice).to_contain_text("端の人が切れそう")
    show([*row, face(0.0, 0.3, height=0.05)], everyone)
    expect(advice).to_have_text("視線の先に余白を残しましょう")
    show([face(left, 0.3, height=0.1) for left in (0.12, 0.24, 0.36, 0.78)], everyone)
    expect(advice).to_have_text("端の人に少し寄ってもらいましょう")

    page.get_by_role("button", name="撮影する").click()
    expect(page.locator("#shot-note")).to_contain_text("少し離れています")
    save_shot(page)
    show([])
    page.evaluate("window.testSubjects = []")


def check_detected_kinds(page):
    """Automatic mode follows the detected kind, while a chosen subject keeps its own guide."""
    advice = page.locator("#camera-advice")
    overlay = page.locator("#subject-frame")

    def candidates(*subjects):
        page.evaluate("(subjects) => { window.testSubjects = subjects; window.testFaces = []; }", subjects)

    def choose_subject(label):
        keep_controls(page)
        page.locator("#subject-mode").get_by_text(label, exact=True).click()

    centered = {"left": 0.3, "top": 0.3, "width": 0.4, "height": 0.4, "confidence": 0.9}
    select_format(page, "feed")
    open_camera(page)
    set_camera_option(page, "自動検出", True)
    start_camera(page)
    choose_subject("自動")
    for kind, label, tip in (
        ("animal", "動物", "目の高さに下げ"),
        ("drink", "飲み物", "縁まで入れ"),
        ("plush", "ぬい", "ぬいの目の高さ"),
        ("plant", "植物", "葉や花に寄る"),
        ("vehicle", "乗り物", "進む先に余白"),
        ("goods", "小物", "周りを空け"),
    ):
        candidates({**centered, "kind": kind})
        expect(advice).to_contain_text(tip)
        expect(overlay).to_have_attribute("data-label", label)
        candidates({**centered, "left": 0.55, "kind": kind})
        expect(advice).to_contain_text("カメラを少し右に")

    # An animal or vehicle on a thirds line leaves room ahead. Other kinds still move to the center.
    on_thirds = {**centered, "left": 0.47}
    candidates({**on_thirds, "kind": "animal"})
    expect(advice).to_contain_text("向く先に余白")
    candidates({**on_thirds, "kind": "drink"})
    expect(advice).to_contain_text("カメラを少し右に")

    # Things of one kind side by side get one frame, but the guidance waits when their kinds differ.
    candidates({**centered, "left": 0.05, "width": 0.4, "kind": "food"}, {**centered, "left": 0.55, "width": 0.4, "kind": "food"})
    expect(overlay).to_have_attribute("data-label", "料理")
    assert page.evaluate("""() => {
        const cherry = {left: 0.1, top: 0.3, width: 0.2, height: 0.2, kind: "food", confidence: 0.6};
        const {kind, left, width} = mainSubject([cherry, {...cherry, left: 0.7}, {...cherry, left: 0.4, width: 0.05}], "auto");
        return kind === "food" && left === 0.1 && Math.abs(width - 0.8) < 0.001;
    }""")
    candidates({**centered, "left": 0.05, "kind": "animal"}, {**centered, "left": 0.55, "kind": "vehicle"})
    expect(advice).to_contain_text("グリッドを目安に")
    expect(overlay).to_be_hidden()

    drink = {**centered, "kind": "drink"}
    dish = {**centered, "left": 0.1, "width": 0.3, "confidence": 0.6, "kind": "dish"}
    candidates(drink)
    choose_subject("モノ撮り")
    choose_composition(page, "中央")
    expect(advice).to_contain_text("中央に置き")
    expect(overlay).to_have_attribute("data-label", "飲み物")
    choose_subject("料理")
    expect(overlay).to_have_attribute("data-label", "飲み物")
    candidates(drink, dish)
    expect(overlay).to_have_attribute("data-label", "食器")
    choose_subject("人物")
    choose_composition(page, "全身")
    expect(overlay).to_be_hidden()
    expect(advice).to_contain_text("頭上と足元に余白")

    choose_subject("自動")
    candidates({**centered, "kind": "animal"})
    expect(advice).to_contain_text("目の高さに下げ")
    page.get_by_role("button", name="撮影する").click()
    expect(page.locator("#shot-note")).to_have_text("構図の目安：目の高さに下げ、向く先に余白を。")
    save_shot(page)


def check_outlines(page):
    """Subjects without a known kind are framed, and a tapped subject is followed."""
    advice = page.locator("#camera-advice")
    overlay = page.locator("#subject-frame")
    marker = page.locator("#object-marker")
    subjects = page.locator("#subject-mode")

    def outline(left, top=0.35, width=0.3, height=0.3):
        point = {"x": left + width / 2, "y": top + height / 2}
        page.evaluate("(outline) => { window.testOutline = outline; window.testSubjects = []; }",
                      {"left": left, "top": top, "width": width, "height": height, "point": point})

    def requested():
        return page.evaluate("window.sentOutline")

    def wait_for_search(x):
        """Wait until a frame is searched at this horizontal position, or without a chosen point for None."""
        for _ in range(50):
            point = (requested() or {}).get("point")
            if point is None if x is None else point and abs(point["x"] - x) < 0.001:
                return
            page.wait_for_timeout(100)
        raise AssertionError((x, requested()))

    outline(0.62)
    select_format(page, "feed")
    open_camera(page)
    keep_controls(page)
    subjects.get_by_text("自動", exact=True).click()
    start_camera(page)
    expect(overlay).to_have_attribute("data-label", "主役")
    expect(advice).to_contain_text("カメラを少し右に")
    assert requested() == {"clear": True}, requested()

    # A known kind comes first.
    page.evaluate("""window.testSubjects = [
        {left: 0.1, top: 0.35, width: 0.3, height: 0.3, kind: "animal", confidence: 0.9}]""")
    expect(overlay).to_have_attribute("data-label", "動物")
    expect(advice).to_contain_text("カメラを少し左に")

    outline(0.1)
    keep_controls(page)
    subjects.get_by_text("モノ撮り", exact=True).click()
    choose_composition(page, "中央")
    expect(overlay).to_have_attribute("data-label", "主役")
    expect(advice).to_contain_text("カメラを少し左に")
    assert requested() == {"besides": ["phone", "goods", "drink", "plant"]}, requested()

    # Nothing is framed and the marker stays while the chosen subject has no outline.
    page.evaluate("window.testOutline = null")
    picker = page.get_by_role("button", name="モノ撮りの目印を置く")
    picker.tap(position={"x": 100, "y": 140})
    expect(advice).to_contain_text("目印を見ながら")
    expect(marker).to_be_visible()
    expect(overlay).to_be_hidden()

    # Then the frame replaces the marker and later frames are searched where the subject has moved.
    outline(0.1)
    expect(overlay).to_be_visible()
    expect(marker).to_be_hidden()
    expect(advice).to_contain_text("カメラを少し左に")
    outline(0.18)
    wait_for_search(0.33)
    outline(0.35)
    expect(advice).to_contain_text("中央に置き")
    wait_for_search(0.5)
    page.evaluate("window.testOutline = null")
    expect(overlay).to_be_hidden()
    expect(marker).to_be_visible()
    keep_controls(page)
    page.get_by_role("button", name="目印を解除").click()
    wait_for_search(None)
    expect(marker).to_be_hidden()

    # Whatever stands out is not taken for a plush toy, until it is tapped.
    outline(0.35)
    keep_controls(page)
    subjects.get_by_text("ぬい撮り", exact=True).click()
    page.wait_for_function("() => window.sentOutline === null")
    expect(overlay).to_be_hidden()
    page.get_by_role("button", name="ぬいの目印を置く").tap(position={"x": 180, "y": 240})
    expect(overlay).to_have_attribute("data-label", "ぬい")
    expect(overlay).to_be_visible()
    assert set(requested()) == {"point"}, requested()

    page.evaluate("window.testOutline = undefined")
    page.get_by_role("button", name="カメラを停止").click()
    page.get_by_role("button", name="写真の編集").click()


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
        page = browser.new_page(**PHONE)
        page.add_init_script(canvas_camera(800, 600, """
            drawing.fillStyle = window.darkFrame ? "#101010" : "#b2c1b5";
            drawing.fillRect(0, 0, 800, 600);
            if (window.paintSubjects && !window.darkFrame) {
                // Something must stand out from the background where the simulated detector reports it.
                const [x, y, width, height] = frameCrop();
                drawing.fillStyle = "#e8b48c";
                for (const subject of [...window.testSubjects, window.testOutline]) {
                    if (!subject) continue;
                    drawing.fillRect(x + subject.left * width, y + subject.top * height,
                        subject.width * width, subject.height * height);
                }
            }
            if (window.clippedFrame) {
                drawing.fillStyle = "#ad3925";
                drawing.fillRect(90, 120, 220, 360);
            }
            if (window.plushScene) {
                drawing.fillStyle = "#ad3925";
                drawing.fillRect(295, 340, 90, 145);
                drawing.fillStyle = "#305094";
                drawing.fillRect(430, 100, 100, 150);
            }
        """))
        page.add_init_script("""
            window.darkFrame = false;
            window.testSubjects = [];
            window.testFaces = [];
            window.testOutline = undefined;
        """ + simulated_detector("""{
            frame: ({outline}) => {
                window.sentOutline = outline;
                return {subjects: window.testSubjects, faces: window.testFaces, outline: outline ? window.testOutline : undefined};
            },
        }"""))
        assert page.goto(args.url).ok
        page.evaluate("window.paintSubjects = true")
        check_live_advice(page)
        page.evaluate("window.paintSubjects = false")
        check_controls_hide(page)
        check_deliberate_crop(page)
        check_crop_advice(page)
        check_story_capture(page)
        page.evaluate("window.paintSubjects = true")
        check_genre_advice(page)
        check_face_advice(page)
        check_detected_kinds(page)
        check_outlines(page)
        page.evaluate("window.paintSubjects = false")
        check_plush_guides(page)
        check_landscape_capture(browser, args.url)
        check_landscape_capture(browser, args.url, mobile=False)
    print("Passed: full-screen camera, composition, deliberate framing, clean story and full-resolution landscape capture.")


if __name__ == "__main__":
    main()
