"""Check that the camera screen stays while another app is open, and that the camera continues on return."""
from playwright.sync_api import expect

from browser_support import (
    PHONE, open_browser, open_camera, open_exposure, parse_arguments, record_errors, set_camera_option,
)
from check_camera_switch import CAMERA


SHOW_PAGE = """(hidden) => {
    Object.defineProperty(document, "hidden", {configurable: true, get: () => hidden});
    document.dispatchEvent(new Event("visibilitychange"));
}"""
RUNNING = "window.streams.filter((stream) => stream.getTracks()[0].readyState === 'live').length"
REMEMBERED = "sessionStorage.length"


def leave(page):
    page.evaluate(SHOW_PAGE, True)
    assert page.evaluate(RUNNING) == 0


def expect_running(page, facing):
    expect(page.locator("#shutter")).to_be_enabled()
    expect(page.locator("#camera-stop")).to_have_count(1)
    assert page.evaluate(RUNNING) == 1
    assert page.evaluate("window.requests.at(-1).facingMode.ideal") == facing
    assert page.evaluate(REMEMBERED) == 0


def check_return(browser, url, options):
    context = browser.new_context(**options)
    page = context.new_page()
    errors = record_errors(page)
    page.add_init_script(CAMERA)
    page.goto(url)
    open_camera(page)
    for label in ("ズーム", "ライト", "セルフタイマー", "明るさ調整"):
        set_camera_option(page, label, True)
    page.locator("#subject-mode").get_by_text("人物", exact=True).click()
    page.locator("#camera-start").click()
    expect_running(page, "environment")
    live = page.locator("#camera-view.camera-live").count()
    page.evaluate("showCameraControls()")
    page.locator("#zoom-tool").get_by_text("2×", exact=True).click()
    page.locator("#timer").click()
    page.locator("#light").check(force=True)
    open_exposure(page)
    page.locator("#exposure").fill("1")

    # Only the camera stops. The screen and what the person chose stay.
    leave(page)
    expect(page.locator("#camera-advice")).to_contain_text("カメラを再開しています。")
    expect(page.locator("#camera-start")).to_be_hidden()
    expect(page.locator("#camera-placeholder")).to_be_hidden()
    expect(page.locator("#shutter")).to_be_disabled()
    assert page.locator("#camera-view.camera-live").count() == live
    page.evaluate(SHOW_PAGE, False)
    expect_running(page, "environment")
    assert page.locator("#camera-view.camera-live").count() == live
    state = page.evaluate("""() => ({
        zoom: cameraStream.getVideoTracks()[0].getSettings().zoom, timer: cameraTools.timerSeconds(),
        exposure: cameraTools.exposureChanged(), light: document.querySelector("#light").checked, genre,
    })""")
    assert state == {"zoom": 2, "timer": 3, "exposure": True, "light": False, "genre": "person"}, state

    # A countdown must not take a photo while away, and leaving again during the restart is fine.
    page.locator("#shutter").click()
    leave(page)
    page.evaluate(SHOW_PAGE, False)
    page.evaluate(SHOW_PAGE, True)
    page.wait_for_function(f"{RUNNING} === 0")
    page.wait_for_timeout(3500)
    expect(page.locator("#camera-view")).to_be_visible()
    page.evaluate(SHOW_PAGE, False)
    expect_running(page, "environment")

    # The front camera stays the front camera.
    page.locator("#camera-switch").click()
    expect(page.locator(".camera-frame.mirrored")).to_have_count(1)
    expect_running(page, "user")
    leave(page)
    page.evaluate(SHOW_PAGE, False)
    expect_running(page, "user")

    # Safari may drop the page meanwhile. The new page opens the camera again by itself.
    leave(page)
    page.reload()
    expect_running(page, "user")
    expect(page.locator("#camera-view")).to_be_visible()
    expect(page.locator("#splash")).to_have_count(0)
    assert page.evaluate("genre") == "person"

    # When the camera cannot restart, the screen says why and offers the start button.
    leave(page)
    page.evaluate("window.refuseFront = true")
    page.evaluate(SHOW_PAGE, False)
    expect(page.locator("#camera-advice")).to_contain_text("カメラを開始できませんでした。")
    expect(page.locator("#camera-start")).to_be_enabled()

    # A camera the person stopped stays off, also after a plain reload.
    page.evaluate("window.refuseFront = false")
    page.locator("#camera-start").click()
    expect_running(page, "user")
    if live:
        page.evaluate("showCameraControls()")
    page.locator("#camera-stop").click()
    page.evaluate(SHOW_PAGE, True)
    page.evaluate(SHOW_PAGE, False)
    page.wait_for_timeout(300)
    expect(page.locator("#camera-start")).to_be_visible()
    assert page.evaluate(RUNNING) == 0
    page.locator("#camera-start").click()
    expect_running(page, "user")
    page.reload()
    expect(page.locator("#photo-start")).to_be_visible()
    assert page.evaluate("window.requests.length") == 0
    assert not errors, errors
    context.close()


if __name__ == "__main__":
    arguments = parse_arguments(__doc__)
    with open_browser() as browser:
        for options in (PHONE, {"viewport": {"width": 1280, "height": 900}}):
            check_return(browser, arguments.url, options)
    print("Camera return: passed")
