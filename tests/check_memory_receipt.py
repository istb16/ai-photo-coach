"""Verify local receipt creation, date choices, privacy and navigation in Chromium."""
import argparse
import os
from time import perf_counter
from urllib.parse import urlsplit
from zipfile import ZipFile

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from check_photo_practice import photo
from check_photo_privacy import FIXTURES, GPS_PHOTO, check_jpeg, download


def check_receipt(page, url):
    requests, errors = [], []
    page.on("request", lambda request: requests.append(request.url) if urlsplit(request.url).scheme in {"http", "https"} else None)
    page.on("pageerror", lambda error: errors.append(str(error)))
    assert page.goto(url, wait_until="networkidle").ok
    page.get_by_role("button", name="見本で試す").click()
    editor_jpeg = download(page, "JPEGを保存").read_bytes()
    initial_requests = len(requests)
    receipt = page.get_by_role("button", name="思い出レシート")
    receipt.click()
    expect(page.locator("#output-modes")).to_be_hidden()
    upload = page.locator("#receipt-input")
    count = page.locator("#receipt-count")
    date = page.get_by_label("レシートの日付（任意）")
    theme = page.get_by_label("テーマ色")
    note = page.get_by_label("思い出のメモ（任意）")
    save = page.get_by_role("button", name="レシートを保存")
    share = page.get_by_role("button", name="レシートを共有")
    preview = page.locator("#receipt-preview")

    upload.set_input_files([photo("private-photo.jpg", (128, 160), color=(174, 46, 32), subject=None)])
    expect(date).to_have_value("")
    expect(page.locator("#receipt-date-help")).to_contain_text("撮影日はありません")
    expect(preview).to_be_visible()
    expect(share).to_be_hidden()
    first = download(page, "レシートを保存")
    check_jpeg(first, (1080, 1440))
    with Image.open(first) as image:
        r, g, b = image.getpixel((420, 48))
        assert r > g + 80 and r > b + 80, (r, g, b)

    upload.set_input_files([
        photo("later.jpg", (170, 128), "2025:05:09", color=(25, 55, 186), subject=None),
        photo("earlier.jpg", (128, 128), "2025:05:01"),
        {"name": "broken.jpg", "mimeType": "image/jpeg", "buffer": b"broken picture"},
    ])
    expect(count).to_have_text("選択 4 / 4枚 · 読み取り済み 3枚 · 読み込めない写真 1枚")
    expect(date).to_have_value("2025-05-01〜2025-05-09")
    expect(page.get_by_role("button", name="レシートに写真を追加")).to_be_disabled()
    expect(page.locator("#receipt-list")).to_contain_text("読み込めませんでした")
    named = download(page, "レシートを保存").read_bytes()
    date.fill("")
    assert download(page, "レシートを保存").read_bytes() != named
    date.fill("2025-05-05")
    expect(page.get_by_role("button", name="写真の撮影日を使う")).to_be_visible()
    page.get_by_role("button", name="写真の撮影日を使う").click()
    expect(date).to_have_value("2025-05-01〜2025-05-09")
    date.fill("")
    theme.fill("#126a54")
    note.fill("窓の近くで撮った写真")
    custom = download(page, "レシートを保存")
    with Image.open(custom) as image:
        assert all(abs(actual - target) < 5 for actual, target in zip(image.getpixel((420, 48)), (18, 106, 84)))
    note.fill("")
    assert download(page, "レシートを保存").read_bytes() != custom.read_bytes()
    page.get_by_role("button", name="写真の色に戻す").click()
    expect(theme).not_to_have_value("#126a54")

    page.get_by_role("button", name="broken.jpgをレシートから除外").click()
    with ZipFile(FIXTURES) as archive:
        large = archive.read("05-large-8064x6048.jpg")
        gps = archive.read(GPS_PHOTO)
    started = perf_counter()
    upload.set_input_files([
        {"name": "large.jpg", "mimeType": "image/jpeg", "buffer": large},
        {"name": "overflow-gps.jpg", "mimeType": "image/jpeg", "buffer": gps},
    ])
    expect(count).to_contain_text("選択 4 / 4枚 · 読み取り済み 4枚")
    expect(count).to_contain_text("上限を超えた写真は追加していません")
    expect(page.locator("#receipt-list")).not_to_contain_text("overflow-gps.jpg")
    expect(save).to_be_enabled()
    print(f"Chromium: render receipt with fourth photo 8064×6048: {perf_counter() - started:.2f} s.")
    expect(date).to_have_value("")
    page.get_by_role("button", name="large.jpgをレシートから除外").click()
    upload.set_input_files({"name": "gps-source.jpg", "mimeType": "image/jpeg", "buffer": gps})
    expect(count).to_contain_text("読み取り済み 4枚")
    exported = download(page, "レシートを保存")
    check_jpeg(exported, (1080, 1440))
    with Image.open(exported) as image:
        assert not image.getexif()
    assert b"gps-source.jpg" not in exported.read_bytes()
    assert b"private-photo.jpg" not in exported.read_bytes()

    page.evaluate("window.receiptCanShare = true")
    note.fill("共有するレシート")
    expect(share).to_be_visible()
    assert page.evaluate("window.receiptShares.length") == 0
    share.click()
    assert page.evaluate("window.receiptShares") == [{"name": "ai-photo-coach-memory-receipt.jpg", "type": "image/jpeg"}]
    page.get_by_role("button", name="カメラで撮る").click()
    expect(page.locator("#camera-view")).to_be_visible()
    expect(page.locator("#camera-video")).to_have_js_property("srcObject", None)
    receipt.click()
    expect(count).to_contain_text("読み取り済み 4枚")
    page.get_by_role("button", name="レシートをやめる").click()
    expect(page.locator("#editor-view")).to_be_visible()
    expect(page.locator("#output-modes")).to_be_visible()
    assert download(page, "JPEGを保存").read_bytes() == editor_jpeg
    receipt.click()
    expect(count).to_have_text("選択 0 / 4枚 · 読み取り済み 0枚")
    expect(preview).to_be_hidden()
    assert len(requests) == initial_requests, requests[initial_requests:]
    assert page.evaluate("() => localStorage.length === 0 && sessionStorage.length === 0")
    assert not errors, errors


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", nargs="?", default="http://127.0.0.1:3000/")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        page.add_init_script("""
            window.receiptCanShare = false;
            window.receiptShares = [];
            navigator.canShare = () => window.receiptCanShare;
            navigator.share = async ({files}) => {
                window.receiptShares.push({name: files[0].name, type: files[0].type});
            };
        """)
        check_receipt(page, args.url)
        browser.close()
    print("Chromium: memory receipt date, palette, metadata, sharing, recovery and navigation passed.")
