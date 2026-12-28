"""Check the optional camera tools, their saved state and the choices kept for the next visit."""
from PIL import Image
from playwright.sync_api import expect

from browser_support import (
    PHONE, check_jpeg, choose_composition, open_browser, open_camera, open_exposure, parse_arguments, record_errors,
    save_shot, select_format, set_camera_option,
)


CAMERA = """
    window.zoomRange = {min: 0.5, max: 10, step: 0.1};
    window.zoomRequests = [];
    window.hasLight = true;
    window.hasColorLock = true;
    window.cameraRequests = 0;
    // The tests send their own tilt. Headless Chromium reports that it has no sensor.
    window.addEventListener("deviceorientation", (event) => {
        if (event.isTrusted) event.stopImmediatePropagation();
    });
    // Safari asks before sharing the tilt. Chromium has no such request.
    window.permission = "granted";
    window.permissionRequests = 0;
    DeviceOrientationEvent.requestPermission = async () => {
        if (!navigator.userActivation.isActive) throw new DOMException("No tap", "NotAllowedError");
        window.permissionRequests += 1;
        return window.permission;
    };
    navigator.mediaDevices.getUserMedia = async ({video}) => {
        window.cameraRequests += 1;
        const canvas = document.createElement("canvas");
        canvas.width = 800;
        canvas.height = 600;
        const drawing = canvas.getContext("2d");
        const stream = canvas.captureStream(20);
        const [track] = stream.getVideoTracks();
        let zoom = 1;
        let torch = false;
        let whiteBalanceMode = "continuous";
        track.getConstraints = () => video;
        track.getCapabilities = () => ({
            ...(window.zoomRange && {zoom: window.zoomRange}), ...(window.hasLight && {torch: true}),
            ...(window.hasColorLock && {whiteBalanceMode: ["manual", "continuous"]}),
        });
        track.getSettings = () => ({zoom, torch, whiteBalanceMode});
        track.applyConstraints = async (constraints) => {
            window.zoomRequests.push(constraints);
            if (window.rejectZoom) throw new DOMException("Unavailable", "OverconstrainedError");
            ({zoom, torch, whiteBalanceMode} = {torch, whiteBalanceMode, ...constraints.advanced[0]});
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
            const data = type === "init" ? {type: "ready"} : type === "compare" ? {type: "compared", sides: null} : {type: "result", subjects: [subject], faces: []};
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
    expect(page.locator("#timer")).to_be_hidden()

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
    assert request["advanced"] == [{"zoom": 2, "torch": False, "whiteBalanceMode": "continuous"}], request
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


def check_light(page):
    """The light starts off, survives a zoom and never stays on by itself."""
    tool = page.locator("#light-tool")
    switch = page.get_by_role("switch", name="ライト", exact=True)
    active = page.locator("#camera-active-tools")
    zoom = page.locator("#zoom-tool")

    def expect_light(on, level):
        page.wait_for_function("""([torch, zoom]) => {
            const settings = cameraStream.getVideoTracks()[0].getSettings();
            return settings.torch === torch && settings.zoom === zoom;
        }""", arg=[on, level], timeout=5000)

    expect(tool).to_be_hidden()
    set_camera_option(page, "ライト", True)
    show_controls(page)
    expect(switch).not_to_be_checked()
    expect_light(False, 1)
    tool.locator("label").tap()
    expect_light(True, 1)
    request = page.evaluate("window.zoomRequests.at(-1)")
    assert request["width"]["ideal"] == 1920 and request["facingMode"] == {"ideal": "environment"}, request
    zoom.get_by_text("2×", exact=True).tap()
    expect_light(True, 2)
    page.evaluate("hideCameraControls()")
    expect(active).to_have_text("ライト · 2×")

    # A refused request returns the switch to the light's real state.
    show_controls(page)
    zoom.get_by_text("1×", exact=True).tap()
    expect_light(True, 1)
    page.evaluate("window.rejectZoom = true")
    tool.locator("label").tap()
    expect(switch).to_be_checked()
    page.evaluate("window.rejectZoom = false")
    tool.locator("label").tap()
    expect_light(False, 1)

    # Every new camera stream and removing the tool turn the light off.
    tool.locator("label").tap()
    expect_light(True, 1)
    page.get_by_role("button", name="撮影する").click()
    page.get_by_role("button", name="撮り直す").click()
    expect(page.locator("#shutter")).to_be_enabled()
    show_controls(page)
    expect(switch).not_to_be_checked()
    expect_light(False, 1)
    tool.locator("label").tap()
    expect_light(True, 1)
    set_camera_option(page, "ライト", False)
    expect(tool).to_be_hidden()
    expect_light(False, 1)

    # A camera without a light does not offer one.
    page.get_by_role("button", name="カメラを停止").click()
    page.evaluate("window.hasLight = false")
    start(page)
    show_controls(page)
    page.get_by_role("button", name="詳細設定").click()
    expect(page.get_by_role("dialog", name="詳細設定").get_by_role("switch", name="ライト")).to_be_hidden()
    page.get_by_role("button", name="完了").click()
    page.evaluate("window.hasLight = true")


def check_color_lock(page):
    """A locked color outlives the photo, because the same camera stream keeps running until the person leaves."""
    tool = page.locator("#color-lock-tool")
    switch = page.get_by_role("switch", name="色味を固定", exact=True)
    active = page.locator("#camera-active-tools")
    zoom = page.locator("#zoom-tool")
    shot = page.get_by_role("dialog", name="撮った写真")
    running = "カメラは動いたままです"
    stopped = "色味の固定が外れました"

    def expect_mode(mode):
        page.wait_for_function(
            "(mode) => cameraStream.getVideoTracks()[0].getSettings().whiteBalanceMode === mode", arg=mode, timeout=5000)

    def lock():
        show_controls(page)
        tool.locator("label").tap()
        expect(switch).to_be_checked()
        expect_mode("manual")
        page.evaluate("window.lockedStream = cameraStream")

    def shoot():
        page.get_by_role("button", name="撮影する").click()
        expect(shot).to_be_visible()

    def retake():
        page.get_by_role("button", name="撮り直す").click()
        expect(page.locator("#shutter")).to_be_enabled()

    def expect_released():
        assert page.evaluate("!heldStream && window.lockedStream.getTracks()[0].readyState === 'ended'")

    # The camera from the check before this one has no light.
    page.get_by_role("button", name="カメラを停止").click()
    start(page)
    expect(tool).to_be_hidden()
    set_camera_option(page, "ライト", True)
    set_camera_option(page, "色味の固定", True)
    show_controls(page)
    expect(switch).not_to_be_checked()
    expect_mode("continuous")
    lock()
    zoom.get_by_text("2×", exact=True).tap()
    page.locator("#light-tool label").tap()
    page.wait_for_function("cameraStream.getVideoTracks()[0].getSettings().torch")
    expect_mode("manual")
    page.evaluate("hideCameraControls()")
    expect(active).to_have_text("ライト · 色味を固定 · 2×")

    # The next photo uses the same stream, and the light does not shine behind this one.
    requests = page.evaluate("window.cameraRequests")
    shoot()
    expect(shot.locator(".camera-held")).to_contain_text(running)
    page.wait_for_function("heldStream && !heldStream.getVideoTracks()[0].getSettings().torch")
    retake()
    assert page.evaluate("cameraStream === window.lockedStream && !heldStream")
    assert page.evaluate("window.cameraRequests") == requests
    show_controls(page)
    expect(switch).to_be_checked()
    expect_mode("manual")
    # Canceling a retake keeps it too.
    page.get_by_role("button", name="撮り直しをやめる").click()
    expect(shot.locator(".camera-held")).to_contain_text(running)
    retake()
    assert page.evaluate("cameraStream === window.lockedStream")

    # The person can stop the camera from the photo, and the next stream chooses its own color.
    shoot()
    shot.get_by_role("button", name="カメラを止める").click()
    expect(shot.locator(".camera-held")).to_contain_text(stopped)
    expect_released()
    retake()
    show_controls(page)
    expect(switch).not_to_be_checked()
    expect_mode("continuous")

    # A refused request returns the switch to the real state.
    page.evaluate("window.rejectZoom = true")
    tool.locator("label").tap()
    expect(switch).not_to_be_checked()
    page.evaluate("window.rejectZoom = false")

    # On phones the next carousel photo starts from the top page, so the color stays locked there.
    page.get_by_role("button", name="カメラを停止").click()
    page.evaluate("showView('editor')")
    select_format(page, "carousel")
    open_camera(page)
    start(page)
    lock()
    page.get_by_role("button", name="撮影する").click()
    expect(page.locator("#editor-view .camera-held")).to_contain_text(running)
    page.get_by_role("button", name="トップに戻る").click()
    expect(page.locator("#photo-start .camera-held")).to_contain_text(running)
    # Looking at the photo again is not another feature.
    page.get_by_role("button", name="編集に戻る").click()
    expect(page.locator("#editor-view .controls .camera-held")).to_contain_text(running)
    page.get_by_role("button", name="トップに戻る").click()
    page.locator("#start-camera").click()
    expect(page.locator("#shutter")).to_be_enabled()
    assert page.evaluate("cameraStream === window.lockedStream")
    page.get_by_role("button", name="カメラを停止").click()
    expect_released()
    page.evaluate("showView('editor')")
    select_format(page, "feed")
    open_camera(page)
    start(page)

    # Going to another app or another feature stops the camera.
    lock()
    shoot()
    page.get_by_role("button", name="調整する").click()
    expect(page.locator("#editor-view .camera-held")).to_contain_text(running)
    page.locator("#editor-view .camera-held button").click()
    expect_released()
    open_camera(page)
    start(page)
    lock()
    shoot()
    page.evaluate("""() => {
        Object.defineProperty(document, "hidden", {value: true, configurable: true});
        document.dispatchEvent(new Event("visibilitychange"));
        delete document.hidden;
    }""")
    expect(shot.locator(".camera-held")).to_contain_text(stopped)
    expect_released()
    retake()
    lock()
    shoot()
    page.evaluate("showView('practice')")
    expect_released()
    page.get_by_role("button", name="調整する").click()

    # Another format needs another resolution. Without a lock, the camera stops after every photo.
    page.evaluate("showView('camera')")
    start(page)
    lock()
    shoot()
    page.get_by_role("button", name="調整する").click()
    select_format(page, "original")
    page.evaluate("showView('camera')")
    start(page)
    expect_released()
    expect_mode("continuous")
    page.get_by_role("button", name="カメラを停止").click()
    page.evaluate("showView('editor')")
    select_format(page, "feed")
    page.evaluate("showView('camera')")
    start(page)
    page.evaluate("window.lockedStream = cameraStream")
    shoot()
    expect(shot.locator(".camera-held")).to_be_hidden()
    expect_released()
    retake()

    # Removing the tool unlocks the color. A camera without the feature does not offer it.
    lock()
    zoom.get_by_text("1×", exact=True).tap()
    set_camera_option(page, "色味の固定", False)
    expect(tool).to_be_hidden()
    expect_mode("continuous")
    set_camera_option(page, "ライト", False)
    page.get_by_role("button", name="カメラを停止").click()
    page.evaluate("window.hasColorLock = false")
    start(page)
    show_controls(page)
    page.get_by_role("button", name="詳細設定").click()
    expect(page.get_by_role("dialog", name="詳細設定").get_by_role("switch", name="色味の固定")).to_be_hidden()
    page.get_by_role("button", name="完了").click()
    page.evaluate("window.hasColorLock = true")


def check_exposure(page):
    """The saved photo has the brightness of the preview."""
    tool = page.locator("#exposure-tool")
    slider = page.get_by_role("slider", name="明るさ", exact=True)
    active = page.locator("#camera-active-tools")
    shot = page.get_by_role("dialog", name="撮った写真")
    expect(tool).to_be_hidden()
    set_camera_option(page, "明るさ調整", True)
    show_controls(page)
    # The slider opens from its icon, in place of the zoom levels, and closes with the other controls.
    toggle = page.get_by_role("button", name="明るさ調整")
    zoom = page.locator("#zoom-tool")
    expect(tool).to_be_hidden()
    expect(zoom).to_be_visible()
    toggle.tap()
    expect(toggle).to_have_attribute("aria-expanded", "true")
    expect(tool).to_be_visible()
    expect(zoom).to_be_hidden()
    page.evaluate("hideCameraControls()")
    show_controls(page)
    expect(toggle).to_have_attribute("aria-expanded", "false")
    expect(zoom).to_be_visible()
    assert page.evaluate("getComputedStyle(video).filter") == "none"

    for value, label in (("1", "+1.0"), ("2", "+2.0"), ("-1.5", "−1.5")):
        open_exposure(page)
        slider.fill(value)
        expect(page.locator("#exposure-value")).to_have_text(label)
        page.evaluate("hideCameraControls()")
        expect(active).to_contain_text(f"明るさ {label}")
        factor = page.evaluate("Number(getComputedStyle(video).filter.match(/brightness\\((.+)\\)/)[1])")
        assert (factor > 1) == (float(value) > 0), factor
        page.get_by_role("button", name="撮影する").click()
        expect(shot).to_be_visible()
        with Image.open(save_shot(page)) as photo:
            saved = photo.convert("RGB").getpixel((photo.width // 2, photo.height // 2))
        # The fake camera shows #b2c1b5.
        expected = [min(255, channel * factor) for channel in (0xB2, 0xC1, 0xB5)]
        assert all(abs(a - b) <= 4 for a, b in zip(saved, expected)), (value, saved, expected)
        page.get_by_role("button", name="撮った写真の確認に戻る").click()
        page.get_by_role("button", name="撮り直す").click()
        expect(page.locator("#shutter")).to_be_enabled()
        # A retake keeps the brightness.
        expect(page.locator("#exposure")).to_have_value(value)

    open_exposure(page)
    page.get_by_role("button", name="明るさを元に戻す").tap()
    expect(slider).to_have_value("0")
    assert page.evaluate("getComputedStyle(video).filter") == "none"
    slider.fill("1")
    set_camera_option(page, "明るさ調整", False)
    expect(tool).to_be_hidden()
    assert page.evaluate("getComputedStyle(video).filter") == "none"
    assert page.evaluate("cameraTools.exposureFactor()") == 1


def check_exposure_drawing(url, browser_name):
    """Every tone is scaled like the preview, also in Safari's engine."""
    with open_browser(browser_name) as browser:
        page = browser.new_page()
        assert page.goto(url).ok
        difference = page.evaluate("""() => {
            const canvas = document.createElement("canvas");
            canvas.width = 256;
            canvas.height = 1;
            const drawing = canvas.getContext("2d", {alpha: false});
            let largest = 0;
            for (const value of [-2, -1, -0.1, 0, 0.1, 1, 2]) {
                exposure.value = String(value);
                for (let x = 0; x < 256; x += 1) {
                    drawing.fillStyle = `rgb(${x}, ${255 - x}, 128)`;
                    drawing.fillRect(x, 0, 1, 1);
                }
                cameraTools.applyExposure(drawing, canvas, cameraTools.exposureFactor());
                const pixels = drawing.getImageData(0, 0, 256, 1).data;
                for (let x = 0; x < 256; x += 1) {
                    [x, 255 - x, 128].forEach((tone, channel) => {
                        const expected = Math.min(255, tone * cameraTools.exposureFactor());
                        largest = Math.max(largest, Math.abs(pixels[x * 4 + channel] - expected));
                    });
                }
            }
            return largest;
        }""")
        assert difference <= 2, (browser_name, difference)


def check_level(context, page):
    level = page.locator("#camera-level")
    device = context.new_cdp_session(page)

    def hold(beta, gamma):
        page.evaluate("""(angles) => window.dispatchEvent(new DeviceOrientationEvent("deviceorientation", angles))""",
                      {"beta": beta, "gamma": gamma})

    def expect_line(edge, tilt):
        """The line's rotation from the nearest edge, clockwise on the screen."""
        page.wait_for_function("""([edge, tilt]) => {
            const {style, hidden} = document.querySelector("#camera-level");
            const turned = Math.abs(parseFloat(style.getPropertyValue("--edge")) - edge) % 180;
            return !hidden && turned === 0 && Math.abs(parseFloat(style.getPropertyValue("--tilt")) - tilt) < 0.1;
        }""", arg=[edge, tilt], timeout=5000)

    hold(80, 0)
    expect(level).to_be_hidden()
    assert page.evaluate("window.permissionRequests") == 0
    set_camera_option(page, "水準器", True)
    assert page.evaluate("window.permissionRequests") == 1
    hold(80, 0)
    expect_line(0, 0)
    expect(level).to_have_attribute("data-straight", "")

    # Upright and turned 10 degrees clockwise or counterclockwise: the horizon turns the other way.
    hold(80, 90)
    expect_line(0, -10)
    expect(level).not_to_have_attribute("data-straight", "")
    hold(80, -90)
    expect_line(0, 10)
    # Held sideways while the screen stays in portrait.
    hold(0, -88)
    expect_line(90, 0)
    hold(5, -90)
    expect_line(90, -5)
    # Pointing straight down has no horizon.
    hold(3, 2)
    expect(level).to_be_hidden()
    hold(80, 0)
    expect(level).to_be_visible()

    # A landscape screen has the same horizon.
    page.set_viewport_size({"width": 844, "height": 390})
    device.send("Emulation.setDeviceMetricsOverride", {
        "width": 844, "height": 390, "deviceScaleFactor": 1, "mobile": True,
        "screenOrientation": {"type": "landscapePrimary", "angle": 90},
    })
    hold(5, -90)
    expect_line(0, -5)
    device.send("Emulation.clearDeviceMetricsOverride")
    page.set_viewport_size(PHONE["viewport"])

    # The line is only on the screen, and the sensor rests while the camera is off.
    page.get_by_role("button", name="カメラを停止").click()
    expect(level).to_be_hidden()
    hold(70, 0)
    expect(level).to_be_hidden()

    # Refusing the tilt still opens the camera, and the settings say why there is no line.
    page.evaluate("window.permission = 'denied'")
    start(page)
    assert page.evaluate("window.permissionRequests") >= 2
    expect(page.locator("#level-note")).to_contain_text("許可されていません")
    page.evaluate("window.dispatchEvent(new DeviceOrientationEvent('deviceorientation'))")
    expect(page.locator("#level-note")).to_contain_text("読み取れません")
    expect(level).to_be_hidden()
    set_camera_option(page, "水準器", False)


def check_timer(page):
    timer = page.locator("#timer")
    countdown = page.locator("#camera-countdown")
    shutter = page.locator("#shutter")
    shot = page.get_by_role("dialog", name="撮った写真")
    set_camera_option(page, "セルフタイマー", True)
    show_controls(page)
    # One button steps through off, 3 and 10 seconds.
    expect(timer).to_have_accessible_name("セルフタイマー オフ")
    for name in ("3秒", "10秒", "オフ", "3秒", "10秒"):
        timer.tap()
        expect(timer).to_have_accessible_name(f"セルフタイマー {name}")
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
    for _ in range(2):
        timer.tap()
    expect(timer).to_have_accessible_name("セルフタイマー 3秒")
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
    expect(page.locator("#timer")).to_have_accessible_name("セルフタイマー オフ")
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
        check_light(page)
        check_color_lock(page)
        check_exposure(page)
        check_level(context, page)
        check_timer(page)
        assert not errors, errors
        check_saved_choices(context, page, args.url)
    for browser_name in ("chromium", "webkit"):
        check_exposure_drawing(args.url, browser_name)
    print("Passed: guidance options, zoom, light, color lock, brightness, level, self timer and choices kept for the next visit.")


if __name__ == "__main__":
    main()
