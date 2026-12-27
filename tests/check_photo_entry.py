"""Check the first screen, file input and camera entry in Chromium."""
from collections import Counter
from pathlib import Path
import re

from playwright.sync_api import expect

from browser_support import (
    PHONE, open_browser, open_camera, parse_arguments, record_requests, select_format, set_camera_option,
)


PHOTO = Path(__file__).resolve().parent / "fixtures/composition/pizza.jpg"


def in_viewport(page, locator):
    bounds = locator.bounding_box()
    assert bounds and bounds["height"] >= 44 and bounds["y"] >= 0, bounds
    assert bounds["y"] + bounds["height"] <= page.viewport_size["height"], bounds


def check_splash(browser, url):
    """The privacy promise covers the first screen for about three seconds, or until a tap or key press."""
    page = browser.new_page(**PHONE)
    splash = page.locator("#splash")
    for close in (lambda: splash.click(), lambda: page.keyboard.press("Tab")):
        assert page.goto(url).ok
        expect(splash).to_contain_text("サーバーに送られません")
        assert splash.bounding_box() == {"x": 0, "y": 0, **PHONE["viewport"]}
        close()
        expect(splash).to_have_count(0)
        expect(page.locator('meta[name="theme-color"]')).to_have_attribute("content", "#f6f7f6")

    for motion in ("no-preference", "reduce"):
        page.emulate_media(reduced_motion=motion)
        assert page.goto(url).ok
        # Seek the animation instead of depending on how fast this machine is.
        page.evaluate("""() => {
          const [animation] = document.querySelector("#splash").getAnimations();
          animation.pause();
          animation.currentTime = 2900;
        }""")
        expect(splash).to_have_css("opacity", "1")
        page.evaluate("document.querySelector('#splash').getAnimations()[0].play()")
        expect(splash).to_have_count(0)
        expect(page.get_by_role("button", name="写真を選ぶ", exact=True)).to_be_visible()
    page.close()

    # The name stays in the middle with one note above and one below, in portrait and landscape.
    for width, height in ((320, 568), (390, 844), (844, 390), (1280, 800)):
        page = browser.new_page(viewport={"width": width, "height": height}, reduced_motion="reduce")
        page.add_init_script("document.addEventListener('animationend', (event) => event.stopPropagation(), true)")
        assert page.goto(url).ok
        above, name, below = (page.locator(f".splash-{part}").bounding_box() for part in ("promise", "name", "detail"))
        assert abs(name["x"] + name["width"] / 2 - width / 2) < 2, name
        assert abs(name["y"] + name["height"] / 2 - height / 2) < height * 0.03, name
        assert above["y"] >= 0 and above["y"] + above["height"] <= name["y"], (above, name)
        assert below["y"] >= name["y"] + name["height"] and below["y"] + below["height"] <= height, (name, below)
        for box in (above, name, below):
            assert box["x"] >= 0 and box["x"] + box["width"] <= width, box
        page.close()

    # Without scripts the splash still gets out of the way.
    context = browser.new_context(**PHONE, java_script_enabled=False)
    page = context.new_page()
    assert page.goto(url).ok
    expect(page.locator("#splash")).to_be_hidden()
    context.close()


def check_mobile(browser, url, width, height):
    page = browser.new_page(
        viewport={"width": width, "height": height}, is_mobile=True, has_touch=True,
    )
    outbound = record_requests(page)
    page.add_init_script("""
      window.mediaStarts = 0;
      const video = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = constraints => {
        window.mediaStarts += 1;
        return video(constraints);
      };
    """)
    assert page.goto(url, wait_until="networkidle").ok
    pick = page.get_by_role("button", name="写真を選ぶ", exact=True)
    camera = page.get_by_role("button", name="カメラで撮る", exact=True)
    in_viewport(page, pick)
    in_viewport(page, camera)
    expect(page.locator("#editor-workspace")).to_be_hidden()
    assert page.evaluate("window.scrollY === 0 && document.documentElement.scrollWidth === window.innerWidth")
    assert page.evaluate("window.mediaStarts") == 0
    before = list(outbound)
    with page.expect_file_chooser() as chooser:
        pick.click()
    chooser.value.set_files(PHOTO)
    expect(page.locator("#preview")).to_be_visible()
    expect(page.locator("#photo-start")).to_be_hidden()
    expect(page.locator("#output-modes")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth === window.innerWidth")
    assert outbound == before, outbound[len(before):]

    # The picture, save and every tool share one screen, and leaving keeps the photo.
    tools = page.locator("#tool-tabs button")
    for control in (page.get_by_role("button", name="JPEGを保存"), *tools.all()):
        in_viewport(page, control)
    for tool in tools.all():
        tool.click()
        expect(tool).to_have_attribute("aria-pressed", "true")
        expect(page.locator(".tool-panel:visible")).to_have_count(1)
        assert page.locator(".stage").bounding_box()["height"] > height * 0.35
    page.get_by_role("button", name="トップに戻る").click()
    expect(pick).to_be_visible()
    page.get_by_role("button", name="編集に戻る").click()
    expect(page.locator("#preview")).to_be_visible()

    if width == 390:
        open_camera(page)
        expect(page.locator("#camera-start")).to_be_visible()
        expect(page.locator("#shutter")).to_be_hidden()
        assert page.evaluate("window.mediaStarts") == 0
        set_camera_option(page, "自動検出", False)
        page.locator("#camera-start").click()
        expect(page.locator("#shutter")).to_be_enabled()
        assert page.evaluate("window.mediaStarts") == 1
        expect(page.locator("#camera-view")).to_be_visible()
        page.locator("#shutter").click()
        shot = page.get_by_role("dialog", name="撮った写真")
        save = shot.get_by_role("button", name="保存")
        retake = shot.get_by_role("button", name="撮り直す")
        for control in (save, retake, shot.get_by_role("button", name="調整する"), page.locator("#shot-note")):
            in_viewport(page, control)
        assert page.locator("#shot-picture").bounding_box()["width"] > width * 0.8

        # A retake without a mission also keeps the first photo and needs no second start button.
        retake.click()
        expect(page.locator("#camera-mission")).to_be_hidden()
        expect(page.locator("#shutter")).to_be_enabled()
        assert page.evaluate("window.mediaStarts") == 2
        page.locator("#shutter").click()
        expect(shot.get_by_role("radio")).to_have_count(2)
        expect(shot.get_by_role("radio", name="2枚目")).to_be_checked()
        shot.get_by_text("1枚目", exact=True).click()
        in_viewport(page, save)
        with page.expect_download() as jpeg:
            save.click()
        assert jpeg.value.path().read_bytes().startswith(b"\xff\xd8")
    page.close()


def check_camera_start(browser, url):
    """One tap on the start page opens the live camera. A refusal shows its reason on the screen."""
    page = browser.new_page(**PHONE)
    assert page.goto(url).ok
    page.keyboard.press("Escape")
    camera = page.get_by_role("button", name="カメラで撮る", exact=True)
    others = [page.locator("#start-pick"), page.locator("#start-sample")]
    assert all(camera.bounding_box()["y"] < other.bounding_box()["y"] for other in others)
    camera.tap()
    expect(page.locator("#shutter")).to_be_enabled()
    expect(page.locator("#camera-view")).to_have_class(re.compile("camera-live"))
    page.get_by_role("button", name="カメラを停止").click()

    page.add_init_script("""navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException("Refused", "NotAllowedError");
    };""")
    page.reload()
    page.keyboard.press("Escape")
    camera.tap()
    reason = page.locator("#camera-advice")
    expect(reason).to_contain_text("許可されませんでした")
    expect(reason).to_be_in_viewport()
    expect(page.get_by_role("button", name="カメラを開始")).to_be_enabled()
    page.close()


def check_desktop(browser, url):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    assert page.goto(url, wait_until="networkidle").ok
    pick = page.get_by_role("button", name="写真を選ぶ", exact=True)
    camera = page.get_by_role("button", name="カメラで撮る", exact=True)
    in_viewport(page, pick)
    in_viewport(page, camera)
    page.get_by_role("link", name="撮影ガイド", exact=True).focus()
    page.keyboard.press("Tab")
    expect(page.locator(".privacy-note summary")).to_be_focused()
    page.keyboard.press("Tab")
    expect(camera).to_be_focused()
    page.keyboard.press("Tab")
    expect(pick).to_be_focused()

    data = page.evaluate_handle("""bytes => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes)], "dropped.jpg", {type: "image/jpeg"}));
      return transfer;
    }""", list(PHOTO.read_bytes()))
    drop = page.locator("#start-drop")
    drop.dispatch_event("dragover", {"dataTransfer": data})
    expect(drop).to_have_attribute("data-dragging", "")
    drop.dispatch_event("drop", {"dataTransfer": data})
    expect(page.locator("#preview")).to_be_visible()
    expect(page.locator("#photo-start")).to_be_hidden()
    expect(page.locator("#source-size")).to_contain_text("px")
    page.locator('input[name="instagram-format"][value="story"]').check()
    expect(page.locator("#preview-ratio")).to_have_text("9:16")
    page.locator('input[name="purpose"][value="original"]').check()
    expect(page.locator("#preview-ratio")).to_have_text("元の比率")
    page.close()


def check_script_names(browser, url):
    """The scripts share one scope, where a second function with the same name silently replaces the first."""
    page = browser.new_page()
    assert page.goto(url).ok
    sources = page.locator("script[src]").evaluate_all("scripts => scripts.map((script) => script.src)")
    names = Counter()
    for source in sources:
        names.update(re.findall(r"^(?:async )?function (\w+)", page.request.get(source).text(), re.MULTILINE))
    assert names, sources
    assert not [name for name, count in names.items() if count > 1], names
    page.close()


def check_format_tools(browser, url):
    """Each format shows only the tools it can use, also after a visit that ended in another format."""
    page = browser.new_page(**PHONE)
    shared = ["写真", "形", "明るさ", "水平", "提案"]

    def check(mode, names):
        select_format(page, mode)
        tabs = page.locator("#tool-tabs button:visible")
        expect(tabs).to_have_count(len(names))
        assert {name.strip() for name in tabs.all_inner_texts()} == set(names), tabs.all_inner_texts()

    for _ in range(2):
        assert page.goto(url).ok
        page.keyboard.press("Escape")
        page.locator("#start-sample").click()
        check("feed", [*shared, "位置", "比べる"])
        check("carousel", [*shared, "位置"])
        check("story", [*shared, "位置", "比べる"])
        check("original", shared)
    page.close()


if __name__ == "__main__":
    url = parse_arguments(__doc__).url
    with open_browser(fake_camera=True) as browser:
        check_splash(browser, url)
        check_mobile(browser, url, 320, 568)
        check_mobile(browser, url, 390, 844)
        check_camera_start(browser, url)
        check_desktop(browser, url)
        check_format_tools(browser, url)
        check_script_names(browser, url)
    print("Chromium: splash, format tools, photo and camera above the fold, keyboard access, drop, manual shutter, and JPEG export passed.")
