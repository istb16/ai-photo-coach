"""Verify local photo observations, selection management and the practice guide."""
import argparse
from io import BytesIO
import os
from struct import pack
from urllib.parse import urlsplit

from PIL import Image, ImageDraw
from playwright.sync_api import expect, sync_playwright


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
    requests = []
    errors = []
    page.on("request", lambda request: requests.append(request.url) if urlsplit(request.url).scheme in {"http", "https"} else None)
    page.on("pageerror", lambda error: errors.append(str(error)))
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
        expect(page.locator("#composition-intent")).to_have_value(composition)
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
    retake = page.get_by_role("button", name="同じお題で撮り直す")
    cancel_retake = page.get_by_role("button", name="撮り直しをやめる")
    camera_mission = page.locator("#camera-mission")
    review = page.locator("#mission-review")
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
            expect(page.locator("#composition-intent")).to_have_value(composition)
        expect(video).to_have_js_property("srcObject", None)
        expect(shutter).to_be_hidden()
        if mission == "light":
            expect(page.get_by_label("自動検出")).to_be_hidden()
            page.get_by_role("button", name="カメラを開始").click()
            expect(shutter).to_be_enabled()
            expect(page.locator("#detection-status")).to_be_hidden()
            page.get_by_role("button", name="カメラを停止").click()
            expect(camera_mission).to_be_visible()
            assert not workers, workers
        if mission != "horizon":
            practice.click()

    page.evaluate("""() => {
      window.missionTestColor = "#db2719";
      navigator.mediaDevices.getUserMedia = async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 480;
        canvas.height = 360;
        const drawing = canvas.getContext("2d");
        const stream = canvas.captureStream(20);
        const [track] = stream.getVideoTracks();
        function paint() {
          if (track.readyState !== "live") return;
          drawing.fillStyle = window.missionTestColor;
          drawing.fillRect(0, 0, canvas.width, canvas.height);
          requestAnimationFrame(paint);
        }
        paint();
        return stream;
      };
    }""")
    page.get_by_label("自動検出").uncheck()
    page.get_by_role("button", name="カメラを開始").click()
    expect(shutter).to_be_enabled()
    expect(shutter).to_be_in_viewport()
    expect(camera_mission).to_be_visible()
    expect(page.locator("#camera-view")).to_be_visible()
    expect(review).to_be_hidden()
    shutter.click()
    expect(page.locator("#preview")).to_be_visible()
    expect(review).to_contain_text("水平線の振り返り")
    expect(page.get_by_role("button", name="JPEGを保存")).to_be_enabled()
    expect(video).to_have_js_property("srcObject", None)
    comparison = page.locator("#mission-comparison")
    choice = page.get_by_role("group", name="編集・保存する写真")
    first_choice = choice.get_by_role("radio", name="最初の写真", exact=True)
    latest_choice = choice.get_by_role("radio", name="撮り直した写真", exact=True)
    first = page.locator("#mission-first")
    latest = page.locator("#mission-latest")
    expect(comparison).to_be_hidden()
    expect(choice).to_be_hidden()
    expect(retake).to_be_in_viewport()
    retake.click()
    expect(camera_mission).to_be_visible()
    expect(shutter).to_be_hidden()
    page.get_by_role("button", name="カメラを開始").click()
    expect(shutter).to_be_enabled()
    cancel_retake.click()
    expect(video).to_have_js_property("srcObject", None)
    expect(retake).to_be_focused()
    expect(retake).to_be_visible()
    expect(comparison).to_be_hidden()
    expect(page.get_by_role("button", name="JPEGを保存")).to_be_enabled()

    page.get_by_role("radio", name="ストーリー").check()
    expect(review).to_contain_text("水平線の振り返り")
    for color, channel, size in [("#1d37dc", 2, (1080, 1920)), ("#22b33b", 1, (480, 360))]:
        if channel == 1:
            page.get_by_role("radio", name="通常の写真").check()
            expect(comparison).to_be_visible()
        page.evaluate("color => { window.missionTestColor = color; }", color)
        retake.click()
        expect(camera_mission).to_contain_text("下の三分割線")
        expect(page.locator("#composition-intent")).to_have_value("sky")
        expect(video).to_have_js_property("srcObject", None)
        page.get_by_role("button", name="カメラを開始").click()
        expect(shutter).to_be_enabled()
        expect(comparison).to_be_hidden()
        shutter.click()
        expect(comparison).to_be_visible()
        expect(latest_choice).to_be_checked()
        for thumbnail, expected_channel in [(first, 0), (latest, channel)]:
            channels = thumbnail.evaluate("""async photo => {
              await photo.decode();
              const canvas = document.createElement("canvas");
              canvas.width = canvas.height = 1;
              const drawing = canvas.getContext("2d");
              drawing.drawImage(photo, 0, 0, 1, 1);
              return Array.from(drawing.getImageData(0, 0, 1, 1).data).slice(0, 3);
            }""")
            assert channels[expected_channel] > max(v for index, v in enumerate(channels) if index != expected_channel) + 75
        with page.expect_download() as saved:
            page.get_by_role("button", name="JPEGを保存").click()
        with Image.open(saved.value.path()) as image:
            assert image.size == size
            center = image.getpixel((size[0] // 2, size[1] // 2))
            assert center[channel] > max(v for index, v in enumerate(center) if index != channel) + 75
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")

        latest_choice.press("ArrowLeft")
        expect(first_choice).to_be_focused()
        expect(first_choice).to_be_checked()
        if channel == 2:
            title = page.get_by_label("ひとこと（任意）")
            expect(title).to_be_enabled()
            title.fill("最初の一枚")
            cover = page.locator('#framing input[value="cover"]')
            contain = page.locator('#framing input[value="contain"]')
            cover.check()
            page.locator("#position").press("End")
            page.get_by_text("明るさ・水平を調整", exact=True).click()
            page.locator("#brightness").press("End")
        with page.expect_download() as saved:
            page.get_by_role("button", name="JPEGを保存").click()
        with Image.open(saved.value.path()) as image:
            if channel == 2:
                assert image.size == (1080, 1920)
            red, green, blue = image.getpixel((image.width // 2, image.height // 2))
            assert red > max(green, blue) + 75
        latest_choice.check()
        expect(page.locator("#brightness")).to_have_value("0")
        if channel == 2:
            expect(title).to_have_value("")
            expect(contain).to_be_checked()
            title.fill("撮り直した一枚")
        first_choice.check()
        expect(page.locator("#brightness")).to_have_value("30")
        if channel == 2:
            expect(title).to_have_value("最初の一枚")
            expect(cover).to_be_checked()
            expect(page.locator("#position")).to_have_value("100")
            latest_choice.check()
            expect(title).to_have_value("撮り直した一枚")
            first_choice.check()

    completed_pair = [image.get_attribute("src") for image in [first, latest]]
    retake.click()
    cancel_retake.click()
    expect(comparison).to_be_visible()
    expect(first_choice).to_be_checked()
    assert completed_pair == [image.get_attribute("src") for image in [first, latest]]
    page.get_by_role("button", name="カメラで撮る", exact=True).click()
    expect(camera_mission).to_be_hidden()
    practice.click()
    open_mission.click()
    page.get_by_label("構図", exact=True).select_option("ground")
    expect(camera_mission).to_be_hidden()
    page.get_by_role("button", name="写真を整える", exact=True).click()
    page.get_by_role("button", name="見本で試す").click()
    expect(page.get_by_role("button", name="JPEGを保存")).to_be_enabled()
    expect(review).to_be_hidden()
    expect(comparison).to_be_hidden()
    expect(choice).to_be_hidden()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", nargs="?", default="http://127.0.0.1:3000/")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            executable_path=os.environ.get("CHROMIUM_PATH"),
            args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
        )
        page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        check_practice(page, args.url)
        page.set_viewport_size({"width": 320, "height": 740})
        check_missions(page, args.url)
        browser.close()
    print("Chromium: mission guidance, manual capture, retake selection, per-photo edits and JPEG export passed.")
