"""Verify retake and edit cards, local output and sharing in Chromium."""
import argparse
from io import BytesIO
import os

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from check_photo_privacy import check_jpeg, download, select_format


def solid_photo(color, name):
    with BytesIO() as stream:
        Image.new("RGB", (480, 640), color).save(stream, "PNG")
        return {"name": name, "mimeType": "image/png", "buffer": stream.getvalue()}


def check_cards(page):
    first = solid_photo((160, 35, 31), "private-first.png")
    second = solid_photo((35, 64, 162), "private-second.png")
    file_input = page.locator("#photo-input")
    card_kind = page.get_by_label("比較の種類")
    card_note = page.get_by_label("試したこと（任意）")
    save_card = page.get_by_role("button", name="カードを保存")
    share_card = page.get_by_role("button", name="カードを共有")

    file_input.set_input_files(first)
    page.locator("#photo-coach summary").click()
    page.get_by_role("button", name="最初の一枚にする").click()
    file_input.set_input_files(second)
    page.locator("#comparison-card summary").click()
    expect(card_kind).to_have_value("retake")
    initial = download(page, "カードを保存")
    check_jpeg(initial, (1080, 1350))
    with Image.open(initial) as card:
        left, right = card.getpixel((240, 610)), card.getpixel((790, 610))
        assert left[0] > left[2] + 100 and right[2] > right[0] + 100, (left, right)
    expect(share_card).to_be_hidden()

    card_note.fill("窓に近づいて、明るいところから撮り直した")
    assert download(page, "カードを保存").read_bytes() != initial.read_bytes()
    page.evaluate("window.shareAvailable = true")
    card_note.fill("背景を多めに残した")
    expect(share_card).to_be_visible()
    assert page.evaluate("window.sharedCards.length") == 0
    share_card.click()
    assert page.evaluate("window.sharedCards") == [{"name": "ai-photo-coach-post-card.jpg", "type": "image/jpeg"}]

    select_format(page, "story")
    expect(card_kind).to_have_value("edit")
    expect(card_kind.locator('option[value="retake"]')).to_be_disabled()
    expect(card_note).to_have_value("")
    page.locator("#photo-adjustments summary").click()
    page.locator("#brightness").press("End")
    story = download(page, "カードを保存")
    check_jpeg(story, (1080, 1920))
    with Image.open(story) as card:
        left, right = card.getpixel((240, 850)), card.getpixel((790, 850))
        assert right[0] >= left[0] + 45 and right[2] >= left[2] + 15, (left, right)
    page.get_by_label("ひとこと（任意）").fill("PRIVATE TEXT IN STORY ONLY")
    expect(save_card).to_be_enabled()
    assert download(page, "カードを保存").read_bytes() == story.read_bytes()

    select_format(page, "original")
    expect(page.locator("#comparison-card")).to_be_hidden()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url", nargs="?", default="http://127.0.0.1:3000/")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH"))
        page = browser.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        page.add_init_script("""
            window.shareAvailable = false;
            window.sharedCards = [];
            navigator.canShare = () => window.shareAvailable;
            navigator.share = async ({files}) => {
                window.sharedCards.push({ name: files[0].name, type: files[0].type });
            };
        """)
        assert page.goto(args.url).ok
        check_cards(page)
        browser.close()
    print("Chromium: retake order, edit differences, post and story JPEG, caption privacy and sharing passed.")
