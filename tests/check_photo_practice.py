"""Verify local photo observations, selection management and the practice guide."""
from io import BytesIO
from struct import pack

from PIL import Image, ImageDraw
from playwright.sync_api import expect

from browser_support import (
    PHONE, canvas_camera, choose_composition, open_browser, open_camera, open_tool, parse_arguments, record_errors,
    record_requests, set_camera_option,
)


def photo(name, size, day=None, color=(71, 24, 20), subject=(130, 85, 60)):
    image = Image.new("RGB", size, color)
    if subject is not None:
        ImageDraw.Draw(image).rectangle((size[0] // 3, size[1] // 3, size[0] * 2 // 3, size[1] * 2 // 3), fill=subject)
    with BytesIO() as output:
        image.save(output, format="JPEG")
        encoded = output.getvalue()
    if day:
        tiff = (
            b"II" + pack("<HI", 42, 8)
            + pack("<HHHIII", 1, 0x8769, 4, 1, 26, 0)
            + pack("<HHHIII", 1, 0x9003, 2, 20, 44, 0)
            + (day + " 12:30:00\0").encode("ascii")
        )
        exif = b"Exif\0\0" + tiff
        encoded = encoded[:2] + b"\xff\xe1" + pack(">H", len(exif) + 2) + exif + encoded[2:]
    return {"name": name, "mimeType": "image/jpeg", "buffer": encoded}


def check_practice(page, url):
    requests = record_requests(page)
    errors = record_errors(page)
    assert page.goto(url, wait_until="networkidle").ok
    before = list(requests)
    page.get_by_role("button", name="撮影の傾向").click()
    expect(page.locator("#output-modes")).to_be_hidden()
    upload = page.locator("#practice-input")
    count = page.locator("#practice-count")
    period = page.locator("#practice-period")
    summary = page.locator("#practice-summary")
    limits = page.locator("#practice-limits")
    bad = {"name": "broken.jpg", "mimeType": "image/jpeg", "buffer": b"damaged"}
    upload.set_input_files([photo("portrait.jpg", (180, 240), "2025:04:02"), bad])
    expect(count).to_contain_text("分析済み 1枚 · 読み込めない写真 1枚")
    expect(limits).to_contain_text("枚数が少ない")
    expect(period).to_contain_text("2025-04-02（1枚 · 日付不明 0枚）")
    expect(page.locator("#practice-list")).to_contain_text("読み込めません")
    upload.set_input_files([
        photo("landscape.jpg", (240, 180), "2025:04:04", color=(18, 24, 85)),
        photo("missing-date.jpg", (180, 180), "2025:02:31"),
    ])
    expect(count).to_contain_text("選択 4 / 12枚 · 分析済み 3枚")
    expect(period).to_have_text("確認できた撮影日 2025-04-02〜2025-04-04（2枚 · 日付不明 1枚）")
    expect(summary).to_contain_text("縦長 1枚、横長 1枚、正方形に近い 1枚")
    expect(summary).to_contain_text("暗め 3枚")
    expect(summary).to_contain_text("赤系が多め 2枚、青系が多め 1枚")
    expect(summary).to_contain_text("中央 3枚")
    expect(page.locator("#practice-task")).to_contain_text("光が当たる向き")

    page.get_by_role("button", name="broken.jpgを除外").click()
    page.get_by_role("button", name="portrait.jpgを除外").click()
    expect(count).to_have_text("選択 2 / 12枚 · 分析済み 2枚")
    expect(period).to_contain_text("2025-04-04（1枚 · 日付不明 1枚）")
    expect(page.locator("#practice-task")).to_contain_text("少し引いて")
    page.get_by_label("練習で撮るもの").select_option("food")
    page.get_by_role("button", name="撮影ガイドを開く").click()
    expect(page.locator("#camera-view")).to_be_visible()
    expect(page.locator("#subject-mode input[value=food]")).to_be_checked()
    expect(page.get_by_role("button", name="カメラを開始")).to_be_visible()
    expect(page.locator("#camera-video")).to_have_js_property("srcObject", None)
    page.get_by_role("button", name="撮影の傾向").click()
    expect(count).to_have_text("選択 2 / 12枚 · 分析済み 2枚")

    page.get_by_role("button", name="すべて取り除く").click()
    expect(summary).to_be_hidden()
    upload.set_input_files([photo(f"small-{i}.jpg", (64, 64)) for i in range(13)])
    expect(count).to_contain_text("選択 12 / 12枚 · 分析済み 12枚")
    expect(count).to_contain_text("上限を超えた写真は追加していません")
    expect(limits).to_contain_text("同じ向き")
    expect(page.locator("#practice-list li")).to_have_count(12)
    expect(page.get_by_role("button", name="写真を追加", exact=True)).to_be_disabled()

    clear = page.get_by_role("button", name="すべて取り除く")
    clear.click()
    upload.set_input_files([photo(f"green-{i}.jpg", (128, 128), color=(20, 170, 55), subject=None) for i in range(3)])
    expect(count).to_have_text("選択 3 / 12枚 · 分析済み 3枚")
    expect(summary).to_contain_text("赤系が多め 0枚、青系が多め 0枚")
    expect(page.locator("#practice-task")).to_contain_text("少し引いて")

    clear.click()
    upload.set_input_files([photo(f"center-{i}.jpg", (128, 128), color=(170, 186, 178), subject=(35, 32, 25)) for i in range(3)])
    expect(page.locator("#practice-task")).to_contain_text("三分割線の近く")
    for genre, composition in [("object", "left"), ("person", "upper"), ("food", "thirds"), ("plush", "place"), ("landscape", "sky")]:
        page.get_by_label("練習で撮るもの").select_option(genre)
        page.get_by_role("button", name="撮影ガイドを開く").click()
        expect(page.locator("#composition-intents :checked")).to_have_value(composition)
        page.get_by_role("button", name="撮影の傾向").click()
    assert requests == before, requests[len(before):]
    assert page.evaluate("() => localStorage.length === 0 && sessionStorage.length === 0")
    assert page.evaluate("async () => (await indexedDB.databases()).length === 0")
    assert not errors, errors
    assert page.reload().ok
    page.get_by_role("button", name="撮影の傾向").click()
    expect(count).to_have_text("選択 0 / 12枚 · 分析済み 0枚")


def check_missions(page, url):
    assert page.goto(url, wait_until="networkidle").ok
    practice = page.get_by_role("button", name="撮影の傾向")
    task = page.get_by_label("今日試す撮り方")
    open_mission = page.get_by_role("button", name="このお題で撮る")
    shot = page.get_by_role("dialog", name="撮った写真")
    retake = shot.get_by_role("button", name="撮り直す")
    save = shot.get_by_role("button", name="保存")
    adjust = shot.get_by_role("button", name="調整する")
    back = page.get_by_role("button", name="撮った写真の確認に戻る")
    cancel_retake = page.get_by_role("button", name="撮り直しをやめる")
    camera_mission = page.locator("#camera-mission")
    review = page.locator("#shot-note")
    video = page.locator("#camera-video")
    shutter = page.get_by_role("button", name="撮影する")

    practice.click()
    expect(open_mission).to_be_in_viewport()
    expect(page.locator("#practice-list")).to_be_hidden()
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    workers = []
    page.on("worker", lambda worker: workers.append(worker.url))
    for mission, genre, composition, guide in [
        ("light", "auto", None, "光が当たる角度"),
        ("space", "object", "left", "右に余白"),
        ("horizon", "landscape", "sky", "下の三分割線"),
    ]:
        task.select_option(mission)
        expect(page.locator("#mission-instruction")).to_contain_text(guide)
        open_mission.click()
        expect(camera_mission).to_contain_text(guide)
        expect(page.locator(f"#subject-mode input[value={genre}]")).to_be_checked()
        if composition:
            expect(page.locator("#composition-intents :checked")).to_have_value(composition)
        expect(video).to_have_js_property("srcObject", None)
        expect(shutter).to_be_hidden()
        if mission == "light":
            page.get_by_role("button", name="詳細設定").click()
            expect(page.get_by_role("switch", name="グリッド")).to_be_visible()
            expect(page.locator("#detection-option")).to_be_hidden()
            page.get_by_role("button", name="完了").click()
            page.get_by_role("button", name="カメラを開始").click()
            expect(shutter).to_be_enabled()
            expect(page.locator("#detection-status")).to_be_hidden()
            page.get_by_role("button", name="カメラを停止").click()
            expect(camera_mission).to_be_visible()
            assert not workers, workers
        if mission != "horizon":
            practice.click()

    page.evaluate("window.missionTestColor = '#db2719'")
    page.evaluate("() => {%s}" % canvas_camera(480, 360, """
        drawing.fillStyle = window.missionTestColor;
        drawing.fillRect(0, 0, 480, 360);
    """))
    set_camera_option(page, "自動検出", False)
    page.get_by_role("button", name="カメラを開始").click()
    expect(shutter).to_be_enabled()
    expect(shutter).to_be_in_viewport()
    expect(camera_mission).to_be_visible()
    expect(page.locator("#camera-view")).to_be_visible()
    expect(shot).to_be_hidden()
    shutter.click()
    expect(shot).to_be_visible()
    expect(review).to_contain_text("水平線の振り返り")
    expect(save).to_be_enabled()
    expect(video).to_have_js_property("srcObject", None)
    choice = shot.get_by_role("group", name="使う写真を選ぶ")
    options = choice.get_by_role("radio")
    expect(choice).to_be_hidden()
    expect(retake).to_be_in_viewport()

    # Retaking opens the camera at once, and leaving it returns to the same photo.
    retake.click()
    expect(shot).to_be_hidden()
    expect(camera_mission).to_be_visible()
    expect(shutter).to_be_enabled()
    cancel_retake.click()
    expect(video).to_have_js_property("srcObject", None)
    expect(shot).to_be_visible()
    expect(choice).to_be_hidden()
    expect(save).to_be_enabled()

    def check_saved(button, channel, size):
        with page.expect_download() as saved:
            button.click()
        with Image.open(saved.value.path()) as image:
            assert size is None or image.size == size, image.size
            center = image.getpixel((image.width // 2, image.height // 2))
            assert center[channel] > max(v for index, v in enumerate(center) if index != channel) + 75, center

    adjust.click()
    expect(shot).to_be_hidden()
    editor_save = page.get_by_role("button", name="JPEGを保存")
    for number, (output, color, channel, size) in enumerate([
        ("ストーリーズ", "#1d37dc", 2, (1080, 1920)), ("通常の写真", "#22b33b", 1, (480, 360)),
    ], start=2):
        open_tool(page, "形")
        page.get_by_role("radio", name=output).check()
        back.click()
        expect(review).to_contain_text("水平線の振り返り")
        page.evaluate("color => { window.missionTestColor = color; }", color)
        retake.click()
        expect(camera_mission).to_contain_text("下の三分割線")
        expect(page.locator("#composition-intents :checked")).to_have_value("sky")
        expect(shutter).to_be_enabled()
        shutter.click()
        expect(options).to_have_count(number)
        expect(options.last).to_be_checked()
        for thumbnail, expected in [(choice.locator("img").first, 0), (choice.locator("img").last, channel)]:
            channels = thumbnail.evaluate("""async photo => {
              await photo.decode();
              const canvas = document.createElement("canvas");
              canvas.width = canvas.height = 1;
              const drawing = canvas.getContext("2d");
              drawing.drawImage(photo, 0, 0, 1, 1);
              return Array.from(drawing.getImageData(0, 0, 1, 1).data).slice(0, 3);
            }""")
            assert channels[expected] > max(v for index, v in enumerate(channels) if index != expected) + 75
        check_saved(save, channel, size)
        expect(shot.get_by_role("status")).to_have_text("JPEGの保存を開始しました。")
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")

        # Every earlier take stays available, with its own adjustments.
        first_size = size if number == 2 else None
        options.last.press("ArrowRight")
        expect(options.first).to_be_focused()
        expect(options.first).to_be_checked()
        check_saved(save, 0, first_size)
        adjust.click()
        if number == 2:
            open_tool(page, "位置")
            title = page.get_by_label("テキスト（任意）", exact=True)
            expect(title).to_be_enabled()
            title.fill("最初の一枚")
            cover = page.locator('#framing input[value="cover"]')
            contain = page.locator('#framing input[value="contain"]')
            cover.check()
            page.locator("#position").press("End")
            open_tool(page, "明るさ")
            page.locator("#brightness").press("End")
        check_saved(editor_save, 0, first_size)
        back.click()
        options.last.check()
        adjust.click()
        expect(page.locator("#brightness")).to_have_value("0")
        if number == 2:
            expect(title).to_have_value("")
            expect(contain).to_be_checked()
            open_tool(page, "位置")
            title.fill("撮り直した一枚")
        back.click()
        options.first.check()
        expect(page.locator("#brightness")).to_have_value("30")
        if number == 2:
            expect(title).to_have_value("最初の一枚")
            expect(cover).to_be_checked()
            expect(page.locator("#position")).to_have_value("100")
            options.last.check()
            expect(title).to_have_value("撮り直した一枚")
            options.first.check()
            expect(title).to_have_value("最初の一枚")
        adjust.click()

    thumbnails = page.locator("#shot-list img").evaluate_all("images => images.map(image => image.src)")
    back.click()
    retake.click()
    cancel_retake.click()
    expect(options.first).to_be_checked()
    assert thumbnails == page.locator("#shot-list img").evaluate_all("images => images.map(image => image.src)")
    page.keyboard.press("Escape")
    expect(shot).to_be_hidden()
    open_camera(page)
    expect(camera_mission).to_be_hidden()
    practice.click()
    open_mission.click()
    choose_composition(page, "地上を広く")
    expect(camera_mission).to_be_hidden()
    page.get_by_role("button", name="写真を整える", exact=True).click()
    open_tool(page, "写真")
    page.get_by_role("button", name="見本で試す").click()
    expect(page.get_by_role("button", name="JPEGを保存")).to_be_enabled()
    expect(back).to_be_hidden()


def check_detection_after_light_mission(browser, url):
    """Leaving the light mission from the top buttons turns automatic detection back on."""
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    assert page.goto(url).ok
    page.get_by_role("button", name="撮影の傾向").click()
    page.locator("#practice-mission").select_option("light")
    page.locator("#open-mission").click()
    page.get_by_role("button", name="カメラを開始").click()
    expect(page.get_by_role("button", name="撮影する")).to_be_enabled()
    expect(page.locator("#detection-status")).to_be_hidden()
    with page.expect_worker():
        page.get_by_role("button", name="カメラで撮る", exact=True).click()
    expect(page.locator("#camera-mission")).to_be_hidden()
    expect(page.locator("#detection-status")).to_be_visible()
    page.close()


if __name__ == "__main__":
    args = parse_arguments(__doc__)
    with open_browser(fake_camera=True) as browser:
        page = browser.new_page(**PHONE)
        check_practice(page, args.url)
        page.set_viewport_size({"width": 320, "height": 740})
        check_missions(page, args.url)
        check_detection_after_light_mission(browser, args.url)
    print("Chromium: mission guidance, detection after a mission, manual capture, retake selection, per-photo edits and JPEG export passed.")
