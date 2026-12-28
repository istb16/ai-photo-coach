"""Check switching to the front camera: the mirrored preview, its guidance, and the photo that is not mirrored."""
from PIL import Image
from playwright.sync_api import expect

from browser_support import (
    PHONE, choose_composition, open_browser, open_camera, parse_arguments, record_errors, save_shot, select_format,
    set_camera_option,
)


# The left half of the camera's own picture is red on the front camera and green on the back camera.
CAMERA = """
    window.cameraCount = 2;
    window.reportsFacing = true;
    window.refuseFront = false;
    window.streams = [];
    window.requests = [];
    window.mostRunning = 0;
    const running = () => window.streams.filter((stream) => stream.getTracks()[0].readyState === "live").length;
    navigator.mediaDevices.enumerateDevices = async () =>
        Array.from({length: window.cameraCount}, () => ({kind: "videoinput"}));
    navigator.mediaDevices.getUserMedia = async ({video}) => {
        window.requests.push(video);
        const facing = video.facingMode.ideal;
        if (facing === "user" && window.refuseFront) throw new DOMException("Busy", "NotReadableError");
        const canvas = document.createElement("canvas");
        [canvas.width, canvas.height] = [600, 800];
        const drawing = canvas.getContext("2d");
        const stream = canvas.captureStream(20);
        const [track] = stream.getVideoTracks();
        let zoom = 1;
        track.getConstraints = () => video;
        track.getCapabilities = () => ({zoom: {min: 1, max: 4}, ...(facing === "environment" && {torch: true})});
        track.getSettings = () => ({zoom, ...(window.reportsFacing && {facingMode: facing})});
        track.applyConstraints = async (constraints) => { ({zoom} = {zoom, ...constraints.advanced[0]}); };
        const paint = () => {
            if (track.readyState !== "live") return;
            drawing.fillStyle = "#b2c1b5";
            drawing.fillRect(0, 0, 600, 800);
            drawing.fillStyle = facing === "user" ? "#c04040" : "#40a040";
            drawing.fillRect(0, 0, 300, 800);
            requestAnimationFrame(paint);
        };
        paint();
        window.streams.push(stream);
        window.mostRunning = Math.max(window.mostRunning, running());
        return stream;
    };
    // The subject is on the right in the camera's own picture.
    window.Worker = class extends EventTarget {
        postMessage({type}) {
            const subject = {left: 0.6, top: 0.3, width: 0.3, height: 0.4, kind: "person", confidence: 0.95};
            const data = type === "init" ? {type: "ready"} : {type: "result", subjects: [subject], faces: []};
            queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", {data})));
        }
        terminate() {}
    };
"""


def start(page):
    page.get_by_role("button", name="カメラを開始").click()
    expect(page.locator("#shutter")).to_be_enabled()


def switch_to(page, name):
    page.get_by_role("button", name=f"{name}カメラに切り替える").click()
    expect(page.locator("#shutter")).to_be_enabled()
    expect(page.locator("#camera-switch")).to_be_enabled()


def expect_left(page, selector, share):
    page.wait_for_function("""([selector, share]) => {
        const element = document.querySelector(selector);
        return !element.hidden && Math.abs(parseFloat(element.style.left) - share) < 0.5;
    }""", arg=[selector, share], timeout=8000)


def check_switch(page):
    open_camera(page)
    expect(page.locator("#camera-switch")).to_be_hidden()
    start(page)
    frame = page.locator(".camera-frame")
    advice = page.locator("#camera-advice span")
    expect_left(page, "#subject-frame", 60)
    expect(frame).not_to_have_class("camera-frame mirrored")
    expect(advice).to_have_text("カメラを少し右に向けましょう", timeout=8000)

    # The phone's screen stays in place while the cameras change, and only one runs at a time.
    page.evaluate("""() => {
        window.leftLive = false;
        new MutationObserver(() => { window.leftLive ||= !cameraView.classList.contains("camera-live"); })
            .observe(cameraView, {attributes: true});
    }""")
    switch_to(page, "前面")
    assert page.evaluate("window.requests.map(({facingMode}) => facingMode.ideal)") == ["environment", "user"]
    assert page.evaluate("window.mostRunning") == 1 and not page.evaluate("window.leftLive")
    expect(frame).to_have_class("camera-frame mirrored")
    # In the mirror the subject is on the left, so the person turns the phone to their left.
    expect_left(page, "#subject-frame", 10)
    expect(advice).to_have_text("カメラを少し左に向けましょう", timeout=8000)
    expect(page.locator("#camera-advice use").first).to_have_attribute("href", "#icon-left")

    # The controls stay reachable while the others are hidden.
    page.evaluate("hideCameraControls()")
    expect(page.locator("#camera-switch")).to_be_visible()


def check_photo(page):
    """The saved photo has the camera's own left and right, and a retake uses the same camera."""
    page.get_by_role("button", name="撮影する").click()
    shot = page.get_by_role("dialog", name="撮った写真")
    expect(shot).to_be_visible()
    expect(shot).to_contain_text("主役の位置が少しずれています")
    with Image.open(save_shot(page)) as photo:
        red, green, _ = photo.convert("RGB").getpixel((photo.width // 4, photo.height // 2))
    assert red > green + 60, (red, green)
    page.get_by_role("button", name="撮った写真の確認に戻る").click()
    page.get_by_role("button", name="撮り直す").click()
    expect(page.locator("#shutter")).to_be_enabled()
    assert page.evaluate("window.requests.at(-1).facingMode.ideal") == "user"
    expect(page.get_by_role("button", name="背面カメラに切り替える")).to_be_visible()

    # A photo leans the other way from its mirrored preview.
    assert page.evaluate("""() => {
        const {tilt} = cameraLevel;
        cameraLevel.tilt = () => 4;
        const leaning = shotContext().tilt;
        cameraLevel.tilt = () => null;
        const unknown = shotContext().tilt;
        cameraLevel.tilt = tilt;
        return [leaning, unknown];
    }""") == [-4, None]


def check_marker_and_line(page):
    page.evaluate("showCameraControls()")
    page.locator("#subject-mode").get_by_text("モノ撮り", exact=True).click()
    choose_composition(page, "左寄せ")
    assert abs(page.evaluate("parseFloat(compositionTarget.style.getPropertyValue('--target-x'))") - 200 / 3) < 0.1
    expect(page.locator("#camera-advice")).to_contain_text("線に寄せ、反対側に余白")
    # The marker appears under the finger, although the picture has it on the other side.
    picker = page.locator("#object-picker")
    box = picker.bounding_box()
    picker.click(position={"x": box["width"] * 0.25, "y": box["height"] * 0.4})
    assert page.evaluate("Math.abs(objectPoint.x - 0.75) < 0.02 && Math.abs(parseFloat(objectMarker.style.left) - 25) < 2")
    picker.press("ArrowRight")
    assert page.evaluate("Math.abs(objectPoint.x - 0.71) < 0.02")

    # Switching looks at something else, so the marker goes. The zoom starts again at 1×.
    set_camera_option(page, "ズーム", True)
    page.evaluate("showCameraControls()")
    page.locator("#zoom-tool").get_by_text("2×", exact=True).tap()
    page.wait_for_function("cameraStream.getVideoTracks()[0].getSettings().zoom === 2")
    switch_to(page, "背面")
    assert page.evaluate("objectPoint === null && !mirrored && cameraTools.zoomLevel() === 1")
    assert page.evaluate("cameraStream.getVideoTracks()[0].getSettings().zoom") == 1
    assert abs(page.evaluate("parseFloat(compositionTarget.style.getPropertyValue('--target-x'))") - 100 / 3) < 0.1


def check_layout(page):
    """The size and the switch fit beside the shutter, also on a small phone."""
    page.get_by_role("button", name="カメラを停止").click()
    page.evaluate("showView('editor')")
    select_format(page, "original")
    open_camera(page)
    start(page)
    expect(page.locator("#camera-switch")).to_be_visible()
    for width, height in ((390, 844), (320, 568), (844, 390)):
        page.set_viewport_size({"width": width, "height": height})
        page.evaluate("captureSize.textContent = '3024 × 4032 px'")
        boxes = [page.locator(name).bounding_box() for name in ("#shutter", "#camera-switch", "#camera-capture-size")]
        for index, first in enumerate(boxes):
            assert first["x"] >= 0 and first["x"] + first["width"] <= width and first["y"] + first["height"] <= height, first
            for second in boxes[index + 1:]:
                assert (first["x"] + first["width"] <= second["x"] or second["x"] + second["width"] <= first["x"]
                        or first["y"] + first["height"] <= second["y"] or second["y"] + second["height"] <= first["y"]
                        ), (width, first, second)
    page.set_viewport_size(PHONE["viewport"])


def check_failures(page):
    # A camera that cannot open gives the reason, and the next start uses the one that worked.
    page.evaluate("window.refuseFront = true")
    page.get_by_role("button", name="前面カメラに切り替える").click()
    expect(page.locator("#camera-advice")).to_contain_text("切り替えられませんでした")
    expect(page.locator("#camera-switch")).to_be_hidden()
    page.evaluate("window.refuseFront = false")
    start(page)
    assert page.evaluate("window.requests.at(-1).facingMode.ideal") == "environment"

    # Tasks name a side, so they start with the back camera.
    switch_to(page, "前面")
    page.evaluate("showView('practice')")
    page.get_by_role("button", name="このお題で撮る").click()
    start(page)
    assert page.evaluate("window.requests.at(-1).facingMode.ideal") == "environment"

    # Without a second camera, or without knowing which way they face, there is nothing to switch.
    for change in ("window.cameraCount = 1", "window.cameraCount = 2; window.reportsFacing = false"):
        page.get_by_role("button", name="カメラを停止").click()
        page.evaluate(change)
        start(page)
        page.wait_for_timeout(300)
        expect(page.locator("#camera-switch")).to_be_hidden()
        assert not page.evaluate("mirrored")


def main():
    args = parse_arguments(__doc__)
    with open_browser() as browser:
        page = browser.new_context(**PHONE).new_page()
        page.add_init_script(CAMERA)
        errors = record_errors(page)
        assert page.goto(args.url).ok
        check_switch(page)
        check_photo(page)
        check_marker_and_line(page)
        check_layout(page)
        check_failures(page)
        assert not errors, errors
    print("Passed: switching cameras, the mirrored preview, its guidance and the photo that is not mirrored.")


if __name__ == "__main__":
    main()
