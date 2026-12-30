"""Check that the camera screen stays while another app is open, and that the camera continues on return."""
import time

from playwright.sync_api import expect

from browser_support import (
    PHONE, open_browser, open_camera, open_exposure, parse_arguments, record_errors, select_format,
    set_camera_option,
)
from check_camera_switch import CAMERA


SHOW_PAGE = """(hidden) => {
    Object.defineProperty(document, "hidden", {configurable: true, get: () => hidden});
    document.dispatchEvent(new Event("visibilitychange"));
}"""
RUNNING = "window.streams.filter((stream) => stream.getTracks()[0].readyState === 'live').length"
REMEMBERED = "sessionStorage.length"


# Keep the camera of the next page waiting, and note every size the picture's frame has from the first paint on.
SLOW_CAMERA = """
    const connect = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = async (constraints) => {
        await new Promise((resolve) => { window.letCamera = resolve; });
        return connect(constraints);
    };
    window.seen = [];
    const look = () => {
        const visible = (selector) => {
            const element = document.querySelector(selector);
            return Boolean(element?.checkVisibility({visibilityProperty: true}) && element.getClientRects().length);
        };
        const now = visible("#splash") ? "splash" : visible("#photo-start") ? "start page" : visible(".camera-frame")
            ? ["x", "y", "width", "height"].map((side) => Math.round(document.querySelector(".camera-frame").getBoundingClientRect()[side])).join(" ")
            : "blank";
        if (window.seen.at(-1) !== now) window.seen.push(now);
        requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
"""


# Every start delivers wide frames at 0.5x first, and turns them upright a moment later.
UNSETTLED_CAMERA = """
    navigator.mediaDevices.getUserMedia = async ({video}) => {
        const canvas = document.createElement("canvas");
        [canvas.width, canvas.height] = [800, 600];
        const drawing = canvas.getContext("2d");
        const stream = canvas.captureStream(30);
        const [track] = stream.getVideoTracks();
        window.zoom = 0.5;
        track.getConstraints = () => video;
        track.getCapabilities = () => ({zoom: {min: 0.5, max: 4}});
        track.getSettings = () => ({zoom: window.zoom, facingMode: "environment"});
        track.applyConstraints = async (constraints) => {
            await new Promise((resolve) => { setTimeout(resolve, 100); });
            window.zoom = constraints.advanced[0].zoom ?? window.zoom;
        };
        setTimeout(() => { [canvas.width, canvas.height] = [600, 800]; }, 400);
        const paint = () => {
            if (track.readyState !== "live") return;
            drawing.fillStyle = "#b2c1b5";
            drawing.fillRect(0, 0, canvas.width, canvas.height);
            requestAnimationFrame(paint);
        };
        paint();
        return stream;
    };
    window.watchPicture = () => {
        const video = document.querySelector("#camera-video");
        if (video?.srcObject && video.videoWidth && getComputedStyle(video).opacity !== "0") {
            const {x, y, width, height} = video.parentElement.getBoundingClientRect();
            const now = [x, y, width, height].map(Math.round).join(" ")
                + ` ${video.videoWidth}x${video.videoHeight} ${window.zoom}`;
            if (window.shown.at(-1) !== now) window.shown.push(now);
        }
        requestAnimationFrame(window.watchPicture);
    };
"""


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


def check_reload(browser, url, mode):
    """A page that was dropped opens the full camera screen at once, before the camera answers."""
    context = browser.new_context(**PHONE)
    page = context.new_page()
    errors = record_errors(page)
    page.add_init_script(CAMERA)
    page.goto(url)
    page.locator("#splash").click()
    page.evaluate("showView('camera')")
    select_format(page, mode)
    page.locator("#camera-start").click()
    expect_running(page, "environment")
    frame = page.locator(".camera-frame").bounding_box()
    leave(page)
    page.add_init_script(SLOW_CAMERA)
    # A slow connection leaves time to paint before the scripts run.
    page.route("**/camera.js", lambda route: (time.sleep(0.4), route.continue_()))
    page.reload()
    page.wait_for_function("Boolean(window.letCamera)")
    page.wait_for_timeout(200)
    expect(page.locator("#camera-view.camera-live")).to_have_count(1)
    expect(page.locator("#camera-advice")).to_contain_text("カメラを再開しています。")
    expect(page.locator("#shutter")).to_be_disabled()
    page.evaluate("letCamera()")
    expect_running(page, "environment")
    page.wait_for_timeout(200)
    expected = " ".join(str(round(frame[side])) for side in ("x", "y", "width", "height"))
    seen = page.evaluate("window.seen")
    assert [state for state in seen if state != "blank"] == [expected], (mode, expected, seen)

    # The person can stop while the camera is still connecting.
    leave(page)
    page.reload()
    page.wait_for_function("Boolean(window.letCamera)")
    page.evaluate("showCameraControls()")
    page.locator("#camera-stop").click()
    page.evaluate("letCamera()")
    expect(page.locator("#camera-start")).to_be_enabled()
    page.wait_for_timeout(200)
    assert page.evaluate(RUNNING) == 0
    assert not errors, errors
    context.close()


def check_settling(browser, url):
    """The first frames are sideways and zoomed out, as on some iPhones. The person never sees them."""
    context = browser.new_context(**PHONE)
    page = context.new_page()
    errors = record_errors(page)
    page.add_init_script(UNSETTLED_CAMERA)
    page.goto(url)
    page.locator("#splash").click()
    page.evaluate("showView('camera')")
    select_format(page, "original")
    set_camera_option(page, "ズーム", True)
    page.evaluate("window.shown = []; watchPicture()")
    settled = "0 90 390 520 600x800 1"
    page.locator("#camera-start").click()
    expect(page.locator("#shutter")).to_be_enabled()
    page.wait_for_timeout(300)
    assert page.evaluate("window.shown") == [settled], page.evaluate("window.shown")
    # The page stays in memory.
    page.evaluate("window.shown = []")
    page.evaluate(SHOW_PAGE, True)
    page.evaluate(SHOW_PAGE, False)
    expect(page.locator("#shutter")).to_be_enabled()
    page.wait_for_timeout(300)
    assert page.evaluate("window.shown") == [settled], page.evaluate("window.shown")
    # The page was dropped.
    page.evaluate(SHOW_PAGE, True)
    page.add_init_script("window.shown = []; watchPicture()")
    page.reload()
    expect(page.locator("#shutter")).to_be_enabled()
    page.wait_for_timeout(300)
    assert page.evaluate("window.shown") == [settled], page.evaluate("window.shown")
    assert not errors, errors
    context.close()


if __name__ == "__main__":
    arguments = parse_arguments(__doc__)
    with open_browser() as browser:
        for options in (PHONE, {"viewport": {"width": 1280, "height": 900}}):
            check_return(browser, arguments.url, options)
        for mode in ("original", "feed", "story"):
            check_reload(browser, arguments.url, mode)
        check_settling(browser, arguments.url)
    print("Camera return: passed")
