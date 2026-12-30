"""Verify that a ZIP and a collage wait for corrections in progress, and that work for a replaced photo stops."""
from zipfile import ZipFile

from PIL import Image, ImageStat
from playwright.sync_api import expect

from browser_support import (
    PHONE, download, open_browser, open_tool, parse_arguments, photo_file, record_errors, select_format, set_slider,
    simulated_detector,
)
from check_background_blur import RED, striped
from check_photo_detail import SIMULATED

BACKGROUND = (60, 100, 250, 1300)


def open_page(browser, url, script):
    page = browser.new_page(**PHONE)
    page.add_init_script(script)
    errors = record_errors(page)
    assert page.goto(url).ok
    page.keyboard.press("Escape")
    return page, errors


def choose(page, name):
    page.locator("#photo-input").set_input_files(photo_file(striped(), name))
    expect(page.locator("#save")).to_be_enabled(timeout=20_000)


def start_blur(browser, url, delay):
    """Two photos, with the subject of the second one still being looked for."""
    page, errors = open_page(browser, url, simulated_detector("{matte: %s}" % RED) + f"window.detectorDelay = {delay};")
    choose(page, "first.png")
    select_format(page, "carousel")
    choose(page, "second.png")
    open_tool(page, "背景")
    set_slider(page, "#background-amount", 80)
    expect(page.locator("#background-status")).to_have_text("主役を探しています。")
    open_tool(page, "写真")
    return page, errors


def contrast(image, box):
    return ImageStat.Stat(image.crop(box).convert("L")).stddev[0]


def check_zip(browser, url):
    page, errors = start_blur(browser, url, delay=700)
    page.get_by_role("button", name="ZIPを準備").click()
    with ZipFile(download(page, "ZIPを保存")) as bundle:
        plain, blurred = (contrast(Image.open(bundle.open(name)), BACKGROUND) for name in ("01.jpg", "02.jpg"))
    assert plain > 60 and blurred < 8, (plain, blurred)
    assert not errors, errors
    page.close()


def check_collage(browser, url):
    """The search ends while the collage is being drawn."""
    page, errors = start_blur(browser, url, delay=300)
    page.locator("#carousel-design summary").click()
    page.locator("#prepare-collage").click()
    expect(page.locator("#status")).to_contain_text("コラージュができました", timeout=20_000)
    assert page.locator("#collage-preview").evaluate("canvas => [canvas.width, canvas.height]") == [1080, 1440]
    assert not errors, errors
    page.close()


def check_replaced_photo(browser, url):
    """Bringing out detail can take a minute, which the next photo must not wait for."""
    page, errors = open_page(browser, url, SIMULATED)
    for number, name in enumerate(("first.png", "second.png"), 1):
        choose(page, name)
        open_tool(page, "画質")
        page.locator("#detail-kinds").get_by_text("ノイズ消し", exact=True).click()
        expect(page.locator("#detail-status")).to_contain_text("処理しています")
        page.wait_for_timeout(500)
        assert page.evaluate("[jobs.length, stopped]") == [number, number - 1]
    # The photos of a carousel all stay in use.
    select_format(page, "carousel")
    page.locator("#photo-input").set_input_files(photo_file(striped(), "third.png"))
    page.wait_for_timeout(500)
    assert page.evaluate("stopped") == 1
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    args = parse_arguments(__doc__)
    with open_browser() as browser:
        check_zip(browser, args.url)
        check_collage(browser, args.url)
        check_replaced_photo(browser, args.url)
    print("Chromium: the ZIP and the collage wait for corrections, and work for a replaced photo stops.")
