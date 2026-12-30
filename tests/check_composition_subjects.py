"""Check the framing advice for each kind of subject, for faces and for subjects without a known kind."""
from playwright.sync_api import expect

from browser_support import (
    check_jpeg, choose_composition, detected_face as face, open_browser, open_camera, parse_arguments, save_shot,
    select_format, set_camera_option, start_camera,
)
from composition_camera import keep_controls, open_composition_page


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


def main():
    args = parse_arguments(__doc__)
    with open_browser() as browser:
        page = open_composition_page(browser, args.url)
        page.evaluate("window.paintSubjects = true")
        check_genre_advice(page)
        check_face_advice(page)
        check_detected_kinds(page)
        check_outlines(page)
    print("Passed: advice for people, food and things, faces, detected kinds and outlined subjects.")


if __name__ == "__main__":
    main()
