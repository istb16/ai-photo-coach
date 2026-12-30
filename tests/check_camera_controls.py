"""Check that the camera controls hide by themselves and come back when they are needed."""
from playwright.sync_api import expect

from browser_support import choose_composition, open_browser, open_camera, parse_arguments, select_format, start_camera
from composition_camera import open_composition_page


def check_controls_hide(page):
    select_format(page, "feed")
    open_camera(page)
    start_camera(page)
    subjects = page.locator("#subject-mode")
    toggle = page.locator("#camera-controls-toggle")
    advice = page.locator("#camera-advice")
    shutter = page.get_by_role("button", name="撮影する")
    marker = page.locator("#object-marker")
    picker = page.locator("#object-picker")

    def expect_hidden():
        expect(subjects).to_be_hidden(timeout=6000)
        expect(page.get_by_role("button", name="詳細設定")).to_be_hidden()
        expect(toggle).to_have_attribute("aria-expanded", "false")
        for control in (advice, shutter, toggle, page.get_by_role("button", name="カメラを停止")):
            expect(control).to_be_visible()

    expect(subjects).to_be_visible()
    before = shutter.bounding_box()
    expect_hidden()
    assert shutter.bounding_box() == before
    # A hidden settings panel must act as part of the picture, except where the advice opens its guide.
    row = subjects.bounding_box()
    # A touch this close would snap to the link, so use an exact click.
    page.mouse.click(row["x"] + 4, row["y"] + row["height"] / 2)
    expect(subjects).to_be_visible()
    page.touchscreen.tap(195, 250)
    expect_hidden()
    toggle.tap()
    expect(toggle).to_have_attribute("aria-expanded", "true")

    subjects.get_by_text("モノ撮り", exact=True).tap()
    expect(toggle).to_have_text("モノ撮り")
    expect_hidden()
    picker.tap(position={"x": 100, "y": 140})
    expect(marker).to_be_visible()
    expect(subjects).to_be_visible()

    choose_composition(page, "右寄せ")
    expect_hidden()

    # Keyboard users keep the settings while focus is inside them.
    toggle.press("Enter")
    expect(subjects).to_be_visible()
    subjects.locator("[name=subject]:checked").focus()
    expect(subjects.locator("[name=subject]:checked")).to_be_focused()
    page.keyboard.press("ArrowLeft")
    page.wait_for_timeout(4600)
    expect(subjects).to_be_visible()
    shutter.focus()
    expect_hidden()

    toggle.tap()
    subjects.get_by_text("モノ撮り", exact=True).tap()
    choose_composition(page, "中央")
    subjects.get_by_text("料理", exact=True).tap()
    page.get_by_role("button", name="カメラを停止").click()
    page.wait_for_timeout(4600)
    expect(subjects).to_be_visible()
    page.get_by_role("button", name="写真の編集").click()


def main():
    args = parse_arguments(__doc__)
    with open_browser() as browser:
        page = open_composition_page(browser, args.url)
        check_controls_hide(page)
    print("Passed: camera controls hide, return on a tap and stay for keyboard users.")


if __name__ == "__main__":
    main()
