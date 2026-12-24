"""Verify manual photo adjustments and optional contour comparison in Chromium."""
import argparse
from io import BytesIO
import os
from zipfile import ZipFile

from PIL import Image, ImageDraw
from playwright.sync_api import expect, sync_playwright

from check_photo_privacy import check_jpeg, download, select_format


def fixture(second=False):
    image = Image.new("RGB", (480, 640), (24, 24, 24))
    draw = ImageDraw.Draw(image)
    draw.line((0, 278, 479, 362), fill=(210, 48, 36), width=12)
    draw.rectangle((165, 95, 305 if second else 245, 175), fill=(140, 140, 140))
    for index in range(55):
        x, y = 80 + index * 19 % 320, 440 + index * 7 % 110
        draw.point((x, y), fill=(170, 170, 170))
    with BytesIO() as stream:
        image.save(stream, "PNG")
        return {"name": "second.png" if second else "first.png", "mimeType": "image/png", "buffer": stream.getvalue()}


def check_adjustments(page):
    first = fixture()
    page.locator("#photo-input").set_input_files(first)
    expect(page.get_by_role("button", name="JPEGを保存")).to_be_enabled()
    original = download(page, "JPEGを保存").read_bytes()
    page.locator("#photo-adjustments summary").click()
    expect(page.locator("#brightness-observation")).to_contain_text("全体の平均明るさ")
    expect(page.locator("#brightness")).to_have_value("0")
    expect(page.locator("#straighten")).to_have_value("0")

    page.locator("#brightness").focus()
    page.locator("#brightness").press("End")
    bright = download(page, "JPEGを保存")
    with Image.open(bright) as result:
        assert all(80 <= channel <= 105 for channel in result.getpixel((80, 200)))
    page.get_by_role("button", name="明るさと水平を元に戻す").click()
    assert download(page, "JPEGを保存").read_bytes() == original

    page.get_by_role("button", name="水平にしたい線を指定").click()
    picker = page.locator("#level-line-preview")
    rect = picker.bounding_box()
    for x, y in ((0.1, 0.447), (0.9, 0.552)):
        picker.tap(position={"x": rect["width"] * x, "y": rect["height"] * y})
    angle = float(page.locator("#straighten").input_value())
    assert -11 < angle < -9, angle
    expect(page.locator("#straighten-notice")).to_contain_text("周囲が切れます")
    rotated = download(page, "JPEGを保存")
    check_jpeg(rotated, (1080, 1440))
    with Image.open(rotated) as output:
        def red_center(x):
            red = [y for y in range(620, 820) if output.getpixel((x, y))[0] > 140]
            return (red[0] + red[-1]) / 2

        assert abs(red_center(220) - red_center(860)) < 12
        expected = page.locator("#preview").evaluate(
            "canvas => Array.from(canvas.getContext('2d').getImageData(540, 720, 1, 1).data).slice(0, 3)"
        )
        assert all(abs(a - b) <= 12 for a, b in zip(output.getpixel((540, 720)), expected))
    page.get_by_role("button", name="明るさと水平を元に戻す").click()
    assert download(page, "JPEGを保存").read_bytes() == original

    page.locator("#photo-coach summary").click()
    page.get_by_role("button", name="最初の一枚にする").click()
    page.locator("#photo-input").set_input_files(fixture(second=True))
    page.get_by_role("button", name="輪郭を比べる").click()
    expect(page.locator("#contour-note")).to_contain_text("模様やノイズ")
    left = page.locator("#contours-before")
    right = page.locator("#contours-after")
    for thumb in (left, right):
        expect(thumb).to_be_visible()
        assert thumb.evaluate("canvas => [canvas.width, canvas.height]") == [180, 240]
    assert left.evaluate("canvas => canvas.toDataURL()") != right.evaluate("canvas => canvas.toDataURL()")
    page.get_by_role("button", name="比較を終える").click()
    expect(right).to_be_hidden()


def check_zip_after_single_edit(page):
    page.locator("#photo-input").set_input_files(fixture())
    expect(page.get_by_role("button", name="JPEGを保存")).to_be_enabled()
    select_format(page, "carousel")
    page.locator("#photo-input").set_input_files(fixture(second=True))
    page.get_by_role("button", name="ZIPを準備").click()
    with ZipFile(download(page, "ZIPを保存")) as bundle:
        original_first, original_second = bundle.read("01.jpg"), bundle.read("02.jpg")
    select_format(page, "feed")
    expect(page.get_by_role("button", name="JPEGを保存")).to_be_enabled()
    page.locator("#brightness").press("End")
    expect(page.locator("#brightness")).to_have_value("30")
    select_format(page, "carousel")
    page.get_by_role("button", name="1枚目・表紙", exact=True).click()
    adjusted = download(page, "この写真を保存").read_bytes()
    assert adjusted != original_first
    page.get_by_role("button", name="ZIPを準備").click()
    with ZipFile(download(page, "ZIPを保存")) as bundle:
        assert bundle.read("01.jpg") == adjusted
        assert bundle.read("02.jpg") == original_second


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", nargs="?", default="http://127.0.0.1:3000/")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        assert page.goto(args.url).ok
        check_adjustments(page)
        check_zip_after_single_edit(page)
        browser.close()
    print("Chromium: brightness adjustment, manual leveling, reset and contour comparison passed.")
