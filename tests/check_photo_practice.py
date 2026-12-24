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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", nargs="?", default="http://127.0.0.1:3000/")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        check_practice(page, args.url)
        browser.close()
    print("Chromium: selected photos, capture dates, local observations, removal, limits and camera guide passed.")
