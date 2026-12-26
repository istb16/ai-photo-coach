"""Check the optional camera tools, their saved state and the choices kept for the next visit."""
from playwright.sync_api import expect

from browser_support import (
    PHONE, check_jpeg, choose_composition, open_browser, open_camera, parse_arguments, record_errors, save_shot,
    select_format, set_camera_option,
)


CAMERA = """
    window.zoomRange = {min: 0.5, max: 10, step: 0.1};
    window.zoomRequests = [];
    navigator.mediaDevices.getUserMedia = async ({video}) => {
        const canvas = document.createElement("canvas");
        canvas.width = 800;
        canvas.height = 600;
        const drawing = canvas.getContext("2d");
        const stream = canvas.captureStream(20);
        const [track] = stream.getVideoTracks();
        let zoom = 1;
        track.getConstraints = () => video;
        track.getCapabilities = () => window.zoomRange ? {zoom: window.zoomRange} : {};
        track.getSettings = () => ({zoom});
        track.applyConstraints = async (constraints) => {
            window.zoomRequests.push(constraints);
            if (window.rejectZoom) throw new DOMException("Unavailable", "OverconstrainedError");
            zoom = constraints.advanced[0].zoom;
        };
        const paint = () => {
            if (track.readyState !== "live") return;
            drawing.fillStyle = "#b2c1b5";
            drawing.fillRect(0, 0, 800, 600);
            requestAnimationFrame(paint);
        };
        paint();
        return stream;
    };
    window.Worker = class extends EventTarget {
        postMessage({type}) {
            const subject = {left: 0.37, top: 0.3, width: 0.25, height: 0.4, kind: "person", confidence: 0.95};
            const data = type === "init" ? {type: "ready"} : {type: "result", subjects: [subject]};
            queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", {data})));
        }
        terminate() {}
    };
"""


def start(page):
    page.get_by_role("button", name="カメラを開始").click()
    expect(page.locator("#shutter")).to_be_enabled()


def show_controls(page):
    page.evaluate("showCameraControls()")


def open_page(context, url):
    page = context.new_page()
    page.add_init_script(CAMERA)
    assert page.goto(url).ok
    return page


def check_guidance_options(page):
    open_camera(page)
    start(page)
    grid = page.locator("#camera-grid")
    frame = page.locator("#subject-frame")
    advice = page.locator("#camera-advice")
    expect(grid).to_be_visible()
    expect(frame).to_be_visible()
    # Nothing extra appears until it is chosen.
    expect(page.locator("#zoom-tool")).to_be_hidden()
    expect(page.locator("#timer-tool")).to_be_hidden()

    # The controls wait while the sheet is open. A tap on the picture closes it.
    page.get_by_role("button", name="詳細設定").tap()
    sheet = page.get_by_role("dialog", name="詳細設定")
    sheet.get_by_role("switch", name="グリッド").tap()
    expect(grid).to_be_hidden()
    page.wait_for_timeout(4400)
    assert not page.evaluate("cameraView.classList.contains('controls-hidden')")
    page.touchscreen.tap(195, 80)
    expect(sheet).to_be_hidden()

    set_camera_option(page, "検出した被写体の枠", False)
    expect(frame).to_be_hidden()
    set_camera_option(page, "一言の案内", False)
    expect(advice).to_have_attribute("data-guidance", "")
    page.evaluate("hideCameraControls()")
    expect(advice).to_be_hidden()
    set_camera_option(page, "一言の案内", True)
    page.evaluate("hideCameraControls()")
    expect(advice).to_be_visible()


def check_zoom(page):
    zoom = page.locator("#zoom-tool")
    active = page.locator("#camera-active-tools")
    set_camera_option(page, "ズーム", True)
    show_controls(page)
    expect(zoom.locator("label")).to_have_text(["0.5×", "1×", "2×"])
    assert page.evaluate("window.zoomRequests.length") == 0
    zoom.get_by_text("2×", exact=True).tap()
    request = page.evaluate("window.zoomRequests.at(-1)")
    assert request["advanced"] == [{"zoom": 2}], request
    assert request["width"]["ideal"] == 1920 and request["facingMode"] == {"ideal": "environment"}, request
    expect(active).to_be_hidden()
    page.evaluate("hideCameraControls()")
    expect(zoom).to_be_hidden()
    expect(active).to_have_text("2×")
    expect(active).to_be_visible()

    # A refused zoom returns to the level that is really in use.
    show_controls(page)
    page.evaluate("window.rejectZoom = true")
    zoom.get_by_text("0.5×", exact=True).tap()
    expect(zoom.get_by_role("radio", name="2×")).to_be_checked()
    page.evaluate("window.rejectZoom = false")

    # A retake keeps the zoom, although it uses a new camera stream.
    page.get_by_role("button", name="撮影する").click()
    page.get_by_role("button", name="撮り直す").click()
    expect(page.locator("#shutter")).to_be_enabled()
    assert page.evaluate("cameraStream.getVideoTracks()[0].getSettings().zoom") == 2
    set_camera_option(page, "ズーム", False)
    assert page.evaluate("cameraStream.getVideoTracks()[0].getSettings().zoom") == 1
    expect(zoom).to_be_hidden()
    set_camera_option(page, "ズーム", True)


def check_timer(page):
    timer = page.locator("#timer-tool")
    countdown = page.locator("#camera-countdown")
    shutter = page.locator("#shutter")
    shot = page.get_by_role("dialog", name="撮った写真")
    set_camera_option(page, "セルフタイマー", True)
    show_controls(page)
    timer.get_by_text("10秒", exact=True).tap()
    shutter.tap()
    expect(countdown).to_have_text("10")
    expect(page.locator("#camera-active-tools")).to_have_text("10秒")
    page.get_by_role("button", name="タイマーを止める").tap()
    expect(countdown).to_be_hidden()
    expect(shutter).to_have_accessible_name("撮影する")

    # Stopping the camera also stops the countdown.
    shutter.tap()
    page.get_by_role("button", name="カメラを停止").click()
    expect(countdown).to_be_hidden()
    start(page)
    show_controls(page)
    timer.get_by_text("3秒", exact=True).tap()
    shutter.tap()
    expect(countdown).to_have_text("3")
    page.wait_for_timeout(1500)
    expect(shot).to_be_hidden()
    expect(shot).to_be_visible(timeout=4000)
    check_jpeg(save_shot(page), (1080, 1440))


def check_saved_choices(context, page, url):
    select_format(page, "story")
    open_camera(page)
    page.locator("#subject-mode").get_by_text("料理", exact=True).click()
    choose_composition(page, "左寄せ")
    page.close()

    page = open_page(context, url)
    # A practice task sets its own subject without replacing the remembered one.
    page.get_by_role("button", name="撮影の傾向").click()
    page.locator("#practice-mission").select_option("horizon")
    page.get_by_role("button", name="このお題で撮る").click()
    expect(page.locator("#subject-mode [value=landscape]")).to_be_checked()
    page.reload()

    open_camera(page)
    expect(page.locator("[name=instagram-format][value=story]")).to_be_checked()
    expect(page.locator("#subject-mode [value=food]")).to_be_checked()
    expect(page.locator("#composition-intents :checked")).to_have_value("thirds")
    start(page)
    assert abs(page.evaluate("frameRatio") - 9 / 16) < 0.001
    expect(page.locator("#camera-grid")).to_be_hidden()
    expect(page.locator("#zoom-tool")).to_be_visible()
    # The timer stays available, but never delays the first photo of a new visit.
    expect(page.get_by_role("radio", name="オフ")).to_be_checked()
    stored = page.evaluate("Object.entries(localStorage)")
    assert [key for key, _ in stored] == ["ai-photo-coach-choices"], stored

    page.get_by_role("button", name="カメラを停止").click()
    page.evaluate("window.zoomRange = null")
    start(page)
    expect(page.locator("#zoom-tool")).to_be_hidden()
    page.get_by_role("button", name="詳細設定").click()
    expect(page.get_by_role("switch", name="ズーム")).to_be_hidden()
    page.get_by_role("button", name="最初の状態に戻す").click()
    expect(page.get_by_role("switch", name="グリッド")).to_be_checked()
    expect(page.get_by_role("switch", name="セルフタイマー")).not_to_be_checked()
    expect(page.locator("#camera-grid")).to_be_visible()
    page.get_by_role("button", name="完了").click()
    page.reload()
    assert page.evaluate("cameraOptions.grid && !cameraOptions.zoom && !cameraOptions.timer")

    # Unknown stored values and blocked storage fall back to the defaults.
    page.evaluate("""() => localStorage.setItem("ai-photo-coach-choices",
        '{"output": {"purpose": "gone"}, "subject": {"genre": "gone", "intents": {"food": "gone"}}, "camera": {"grid": 1}}')""")
    page.reload()
    assert page.evaluate("mode === 'feed' && genre === 'auto' && cameraOptions.grid")
    page.close()
    blocked = context.new_page()
    errors = record_errors(blocked)
    blocked.add_init_script("""Object.defineProperty(window, "localStorage", {
        get() { throw new DOMException("Blocked", "SecurityError"); },
    });""")
    assert blocked.goto(url).ok
    open_camera(blocked)
    set_camera_option(blocked, "グリッド", False)
    assert blocked.evaluate("cameraOptions.grid") is False
    assert not errors, errors
    blocked.close()


def main():
    args = parse_arguments(__doc__)
    with open_browser() as browser:
        context = browser.new_context(**PHONE)
        page = open_page(context, args.url)
        errors = record_errors(page)
        check_guidance_options(page)
        check_zoom(page)
        check_timer(page)
        assert not errors, errors
        check_saved_choices(context, page, args.url)
    print("Passed: guidance options, zoom, self timer and choices kept for the next visit.")


if __name__ == "__main__":
    main()
