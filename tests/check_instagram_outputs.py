"""Verify dimensions, layout isolation and ZIP ordering for Instagram outputs."""
import argparse
from io import BytesIO
import os
from zipfile import ZipFile

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from check_photo_privacy import FIXTURES, download, load_photo


def jpeg_size(source):
    with Image.open(source) as image:
        assert image.format == "JPEG"
        return image.size


def comparison_pixels(image):
    return image.evaluate("""async image => {
        await image.decode();
        const sample = document.createElement("canvas");
        sample.width = 16;
        sample.height = 16;
        sample.getContext("2d").drawImage(image, 0, 0, 16, 16);
        return { width: image.naturalWidth, height: image.naturalHeight, pixels: sample.toDataURL() };
    }""")


def check_comparison_restart(page, fixtures):
    modes = page.locator("#output-modes")
    before = page.locator("#compare-before")
    after = page.locator("#compare-after")
    comparison = page.locator("#compare-photos")
    first = comparison_pixels(before)
    assert (first["width"], first["height"]) == (1080, 1440)
    load_photo(page, fixtures, "02-crop-needs-padding.jpg")
    expect(after).to_be_visible()
    second = comparison_pixels(after)
    assert (second["width"], second["height"]) == (1080, 1440)
    assert first["pixels"] != second["pixels"]
    assert comparison_pixels(before) == first

    modes.get_by_text("ストーリー", exact=True).click()
    expect(comparison).to_be_hidden()
    modes.get_by_text("フィード", exact=True).click()
    expect(after).to_be_visible()
    assert comparison_pixels(before) == first and comparison_pixels(after) == second

    page.get_by_role("button", name="比較を終える").click()
    expect(comparison).to_be_hidden()
    expect(page.locator("#compare-before[src], #compare-after[src]")).to_have_count(0)
    page.get_by_role("button", name="最初の一枚にする").click()
    expect(before).to_be_visible()
    expect(after).to_be_hidden()
    assert comparison_pixels(before) == second

    load_photo(page, fixtures, "01-crop-movable.jpg")
    expect(after).to_be_visible()
    assert comparison_pixels(before) == second
    assert comparison_pixels(after)["pixels"] != second["pixels"]


def check_outputs(browser, url):
    page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    assert page.goto(url).ok
    formats = page.locator("#feed-formats")
    modes = page.locator("#output-modes")
    slider = page.get_by_role("slider")

    with ZipFile(FIXTURES) as fixtures:
        load_photo(page, fixtures, "01-crop-movable.jpg")
        expect(slider).to_be_visible()
        slider.fill("74")
        page.locator("#photo-coach summary").click()
        page.get_by_role("button", name="最初の一枚にする").click()
        expect(page.locator("#compare-before")).to_be_visible()

        for label, size in (
            ("4:5", (1080, 1350)), ("1:1", (1080, 1080)),
            ("横長", (1080, 566)), ("3:4", (1080, 1440)),
        ):
            formats.get_by_text(label, exact=True).click()
            assert jpeg_size(download(page, "JPEGを保存")) == size
            if label != "3:4":
                expect(page.locator("#compare-photos")).to_be_hidden()
        expect(slider).to_have_value("74")
        expect(page.locator("#compare-before")).to_be_visible()

        original = download(page, "JPEGを保存").read_bytes()
        modes.get_by_text("ストーリー", exact=True).click()
        empty_story = download(page, "JPEGを保存").read_bytes()
        page.get_by_label("ひとこと（任意）").fill("Story caption")
        story = download(page, "JPEGを保存").read_bytes()
        assert story != empty_story and jpeg_size(BytesIO(story)) == (1080, 1920)
        modes.get_by_text("フィード", exact=True).click()
        assert download(page, "JPEGを保存").read_bytes() == original

        modes.get_by_text("カルーセル", exact=True).click()
        first = download(page, "この写真を保存").read_bytes()
        load_photo(page, fixtures, "03-orientation-6.jpg")
        expect(page.locator("#source-size")).to_have_text("1200 × 1600 px")
        second = download(page, "この写真を保存").read_bytes()
        assert first != second
        page.get_by_role("button", name="2枚目を前へ").click()
        page.get_by_role("button", name="ZIPを準備").click()
        with ZipFile(download(page, "ZIPを保存")) as archive:
            assert archive.namelist() == ["01.jpg", "02.jpg"]
            assert archive.read("01.jpg") == second
            assert archive.read("02.jpg") == first
            assert jpeg_size(BytesIO(second)) == (1080, 1440)

        modes.get_by_text("フィード", exact=True).click()
        check_comparison_restart(page, fixtures)

    page.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", nargs="?", default="http://127.0.0.1:3000/")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        check_outputs(browser, args.url)
        browser.close()
    print("Passed: output dimensions, story caption, carousel order and retake comparison restart.")
