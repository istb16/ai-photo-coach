"""Verify stacking edits: every tool starts again on the finished picture, and each step can be undone and redone."""
from PIL import Image
from playwright.sync_api import expect

from browser_support import PHONE, check_jpeg, download, open_browser, open_tool, parse_arguments, photo_file, saved, select_format, set_slider
from check_photo_detail import GRAY, choose, close_to, jobs, middle, open_page, wait_for

STACKED = "今の仕上がりに重ねました"


def stack(page):
    page.locator("#stack-edits").click()
    expect(page.locator("#status")).to_contain_text(STACKED, timeout=20_000)
    expect(page.locator("#undo-stack")).to_be_enabled()


def check_steps(browser, url):
    """The same tool adds up, and every step keeps its own settings."""
    page, errors = open_page(browser, url, Image.new("RGB", (1500, 2000), GRAY))
    select_format(page, "original")
    button, undo, redo = (page.locator(name) for name in ("#stack-edits", "#undo-stack", "#redo-stack"))
    original = download(page, "JPEGを保存").read_bytes()
    expect(button).to_be_disabled()
    expect(undo).to_be_hidden()
    open_tool(page, "補正")
    set_slider(page, "#brightness", -30)
    assert close_to(middle(saved(page)), (84, 84, 84))
    stack(page)
    expect(page.locator("#brightness")).to_have_value("0")
    expect(button).to_be_disabled()
    assert close_to(middle(saved(page)), (84, 84, 84))
    set_slider(page, "#brightness", -30)
    path = download(page, "JPEGを保存")
    check_jpeg(path, (1500, 2000))
    assert close_to(middle(saved(page)), (59, 59, 59))

    undo.click()
    expect(page.locator("#brightness")).to_have_value("-30")
    expect(undo).to_be_hidden()
    expect(button).to_be_hidden()
    assert close_to(middle(saved(page)), (84, 84, 84))
    # Going forward brings back what was chosen on top.
    redo.click()
    expect(page.locator("#brightness")).to_have_value("-30")
    assert close_to(middle(saved(page)), (59, 59, 59))
    # After another change there is nothing to go forward to.
    undo.click()
    expect(redo).to_be_enabled()
    set_slider(page, "#brightness", 0)
    expect(redo).to_be_hidden()
    expect(button).to_be_disabled()
    assert download(page, "JPEGを保存").read_bytes() == original
    assert not errors, errors
    page.close()


def check_detail(browser, url):
    """Less noise first, then finer detail on top. The step is made at the size of the photo, not of the format."""
    page, errors = open_page(browser, url, Image.new("RGB", (1500, 2000), GRAY))
    page.evaluate("window.answer = 'done'")
    open_tool(page, "画質")
    choose(page, "ノイズ消し")
    wait_for(page, "jobs.length", 1)
    expect(page.locator("#stack-edits")).to_be_enabled()
    # A change while it works wins over the step.
    page.evaluate("window.answer = null")
    page.locator("#stack-edits").click()
    wait_for(page, "jobs.length", 2)
    set_slider(page, "#detail-amount", 50)
    page.evaluate("window.answer = 'done'; jobs.at(-1).respond('done')")
    expect(page.locator("#stack-edits")).to_be_enabled()
    expect(page.locator("#undo-stack")).to_be_hidden()
    set_slider(page, "#detail-amount", 100)
    stack(page)
    assert jobs(page)[-1] == ["clean", 1500, 2000, 1]
    expect(page.locator("#detail-kinds").get_by_role("radio", name="元のまま")).to_be_checked()
    assert close_to(middle(saved(page)), (40, 160, 80))
    choose(page, "高画質化")
    expect(page.locator("#detail-status")).to_contain_text("細かい所をはっきりさせました")
    assert close_to(middle(saved(page)), (160, 60, 60))
    stack(page)
    page.locator("#undo-stack").click()
    expect(page.locator("#detail-kinds").get_by_role("radio", name="高画質化")).to_be_checked()
    page.locator("#undo-stack").click()
    expect(page.locator("#detail-kinds").get_by_role("radio", name="ノイズ消し")).to_be_checked()
    assert close_to(middle(saved(page)), (40, 160, 80))
    assert not errors, errors
    page.close()


def check_small_and_failed(browser, url):
    """A small photo keeps the added pixels. A step that fails leaves everything as it was."""
    page, errors = open_page(browser, url, Image.new("RGB", (540, 720), GRAY))
    page.evaluate("window.answer = 'done'")
    open_tool(page, "画質")
    choose(page, "高画質化")
    expect(page.locator("#detail-status")).to_contain_text("細かい所をはっきりさせました")
    stack(page)
    open_tool(page, "写真")
    expect(page.locator("#source-size")).to_have_text("1080 × 1440 px")
    page.close()

    page, more = open_page(browser, url, Image.new("RGB", (1500, 2000), GRAY))
    page.evaluate("window.answer = 'done'")
    open_tool(page, "画質")
    choose(page, "ノイズ消し")
    expect(page.locator("#stack-edits")).to_be_enabled()
    page.evaluate("window.answer = 'failed'")
    page.locator("#stack-edits").click()
    expect(page.locator("#status")).to_contain_text("重ねられませんでした")
    expect(page.locator("#undo-stack")).to_be_hidden()
    assert close_to(middle(saved(page)), (40, 160, 80))
    assert not errors + more, errors + more
    page.close()


def check_room(browser, url):
    """On a narrow phone, every button of the top bar fits beside the others, and the picture keeps its size."""
    page = browser.new_page(**{**PHONE, "viewport": {"width": 360, "height": 740}})
    page.add_init_script("navigator.canShare = () => true; navigator.share = async () => {};")
    assert page.goto(url).ok
    page.keyboard.press("Escape")
    page.locator("#photo-input").set_input_files(photo_file(Image.new("RGB", (900, 1200), GRAY)))
    expect(page.locator("#share")).to_be_visible(timeout=20_000)
    open_tool(page, "補正")
    before = page.locator("#preview").bounding_box()
    set_slider(page, "#brightness", -30)
    expect(page.locator("#stack-edits")).to_be_enabled()
    stack(page)
    expect(page.locator("#share")).to_be_visible(timeout=20_000)
    page.evaluate("document.querySelector('#shot-back').hidden = false")
    boxes = [box for box in (button.bounding_box() for button in page.locator("#editor-heading button").all()) if box]
    assert len(boxes) == 6 and boxes[-1]["x"] + boxes[-1]["width"] <= 360, boxes
    assert all(left["x"] + left["width"] <= right["x"] for left, right in zip(boxes, boxes[1:])), boxes
    assert page.locator("#preview").bounding_box() == before
    page.close()


def check_carousel(browser, url):
    """Stacking replaces only the chosen photo, in its place, with its framing."""
    page, errors = open_page(browser, url, Image.new("RGB", (1080, 1440), GRAY))
    select_format(page, "carousel")
    page.locator("#photo-input").set_input_files(photo_file(Image.new("RGB", (1080, 1440), (200, 200, 200)), "second.png"))
    expect(page.locator("#save")).to_be_enabled(timeout=20_000)
    open_tool(page, "補正")
    set_slider(page, "#brightness", -30)
    expect(page.locator("#stack-edits")).to_be_enabled()
    stack(page)
    open_tool(page, "写真")
    rows = page.locator("#carousel-list > li")
    expect(rows).to_have_count(2)
    assert close_to(middle(Image.open(download(page, "この写真を保存")).convert("RGB")), (140, 140, 140))
    rows.nth(0).locator(".photo-choice").click()
    expect(page.locator("#undo-stack")).to_be_hidden()
    assert close_to(middle(Image.open(download(page, "この写真を保存")).convert("RGB")), GRAY)
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    args = parse_arguments(__doc__)
    with open_browser() as browser:
        check_steps(browser, args.url)
        check_detail(browser, args.url)
        check_small_and_failed(browser, args.url)
        check_carousel(browser, args.url)
        check_room(browser, args.url)
    print("Stacked edits, undo and redo, sizes, failures and the carousel passed.")
