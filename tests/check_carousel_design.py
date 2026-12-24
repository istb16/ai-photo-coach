"""Verify color matching, per-photo layouts, collage and ZIP recovery in Chromium."""
import argparse
from io import BytesIO
import os
from time import perf_counter
from urllib.parse import urlsplit
from zipfile import ZipFile

from PIL import Image, ImageDraw
from playwright.sync_api import expect, sync_playwright

from check_photo_privacy import FIXTURES, check_jpeg, download, select_format


def photo(name, color, patches=False):
    image = Image.new("RGB", (270, 360), color)
    if patches:
        draw = ImageDraw.Draw(image)
        draw.rectangle((155, 70, 230, 140), fill=(173, 135, 107))
        draw.rectangle((155, 220, 230, 285), fill=(18, 36, 175))
    with BytesIO() as output:
        image.save(output, "PNG")
        return {"name": name, "mimeType": "image/png", "buffer": output.getvalue()}


def check_design(page):
    select_format(page, "carousel")
    upload = page.locator("#photo-input")
    with ZipFile(FIXTURES) as fixtures:
        large_bytes = fixtures.read("05-large-8064x6048.jpg")
    large = {"name": "large.jpg", "mimeType": "image/jpeg", "buffer": large_bytes}
    upload.set_input_files([
        photo("reference.png", (170, 182, 192)),
        photo("target.png", (82, 82, 82), patches=True),
        large,
        photo("fourth.png", (145, 100, 120)),
    ])
    page.locator("#carousel-design summary").click()
    select = lambda label: page.get_by_role("button", name=label, exact=True).click()
    save = "この写真を保存"
    select("2枚目")
    unadjusted = download(page, save).read_bytes()
    select("1枚目・表紙")
    reference = page.get_by_role("button", name="この写真を見本にする")
    reference.click()
    select("2枚目")
    strength = page.locator("#match-strength")
    strength.press("End")
    adjusted = download(page, save)
    with Image.open(adjusted) as image, Image.open(BytesIO(unadjusted)) as original:
        r, g, b = image.getpixel((220, 780))
        assert g >= 95 and b >= r + 5, (r, g, b)
        for point in ((760, 415), (760, 990)):
            assert all(abs(a - b) <= 3 for a, b in zip(image.getpixel(point), original.getpixel(point)))
    strength.press("Home")
    assert download(page, save).read_bytes() == unadjusted
    strength.press("End")
    page.get_by_role("button", name="色合わせを解除").click()
    assert download(page, save).read_bytes() == unadjusted
    select("1枚目・表紙")
    reference.click()
    select("2枚目")
    expect(strength).to_have_value("100")
    layout = page.get_by_label("この写真のレイアウト")
    layout.select_option("magazine")
    page.get_by_label("雑誌風のキャプション（任意）").fill("カフェの朝")
    magazine = download(page, save)
    with Image.open(magazine) as image:
        assert abs(image.getpixel((28, 100))[0] - 244) <= 3
        assert image.getpixel((250, 200))[0] < 120

    select("3枚目")
    page.get_by_text("枠いっぱい", exact=True).click()
    position = page.locator("#position")
    position.press("End")
    select("4枚目")
    layout.select_option("margin")
    page.get_by_role("button", name="4枚目を前へ", exact=True).click()
    expect(layout).to_have_value("margin")
    select("4枚目")
    expect(position).to_have_value("100")

    expected = []
    for label in ("1枚目・表紙", "2枚目", "3枚目", "4枚目"):
        select(label)
        jpeg = download(page, save)
        check_jpeg(jpeg, (1080, 1440))
        expected.append(jpeg.read_bytes())
    assert expected[1] == magazine.read_bytes()
    started = perf_counter()
    page.get_by_role("button", name="ZIPを準備", exact=True).click()
    with ZipFile(download(page, "ZIPを保存")) as bundle:
        assert bundle.namelist() == ["01.jpg", "02.jpg", "03.jpg", "04.jpg"]
        assert [bundle.read(name) for name in bundle.namelist()] == expected
    print(f"Chromium: 4-photo ZIP including 8064×6048 input, click to download: {perf_counter() - started:.2f} s.")
    collage = page.get_by_role("button", name="コラージュを作る")
    collage.click()
    expect(page.locator("#collage-preview")).to_be_visible()
    check_jpeg(download(page, "コラージュJPEGを保存"), (1080, 1440))
    with ZipFile(download(page, "ZIPを保存")) as bundle:
        assert [bundle.read(name) for name in bundle.namelist()] == expected

    page.get_by_role("button", name="4枚目を削除", exact=True).click()
    upload.set_input_files({"name": "broken.jpg", "mimeType": "image/jpeg", "buffer": b"broken"})
    collage.click()
    expect(page.locator("#status")).to_contain_text("4枚目から先を準備できませんでした。")
    expect(page.locator("#collage-preview")).to_be_hidden()
    page.get_by_role("button", name="4枚目を削除", exact=True).click()
    collage.click()
    check_jpeg(download(page, "コラージュJPEGを保存"), (1080, 1440))
    page.get_by_role("button", name="1枚目・表紙を削除", exact=True).click()
    expect(page.locator("#match-controls")).to_be_hidden()
    expect(page.locator("#collage-preview")).to_be_hidden()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", nargs="?", default="http://127.0.0.1:3000/")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        requests = []
        page.on("request", lambda request: requests.append(request.url) if urlsplit(request.url).scheme in {"http", "https"} else None)
        assert page.goto(args.url, wait_until="networkidle").ok
        initial_requests = len(requests)
        check_design(page)
        assert len(requests) == initial_requests, requests[initial_requests:]
        browser.close()
    print("Chromium: color matching, protected hues, layouts, ordered JPEG and ZIP, collage and recovery passed.")
