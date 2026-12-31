"""Shared browser setup, photo inputs and output checks for the test scripts."""
import argparse
from contextlib import contextmanager
from io import BytesIO
import os
from pathlib import Path
from urllib.parse import urlsplit

from PIL import Image
from playwright.sync_api import expect, sync_playwright


FIXTURES = Path(__file__).resolve().parents[1] / "docs/verification/ai-photo-coach-iphone15pro-fixtures.zip"
GPS_PHOTO = "06-AIPC-DUMMY-GPS-ORIGINAL.jpg"
PHONE = {"viewport": {"width": 390, "height": 844}, "is_mobile": True, "has_touch": True}

# Chromium's own software GPU, for machines without one.
SOFTWARE_GPU = ("--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-webgpu-adapter=swiftshader")


def parse_arguments(description, default_browser=None):
    """Read the app URL, and the browser for the checks that also run on WebKit."""
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("url", nargs="?", default="http://127.0.0.1:3000/")
    if default_browser:
        parser.add_argument("--browser", choices=("chromium", "webkit"), default=default_browser)
    return parser.parse_args()


@contextmanager
def open_browser(name="chromium", fake_camera=False, extra=()):
    arguments = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] if fake_camera else []
    executable = os.environ.get("CHROMIUM_PATH") if name == "chromium" else None
    with sync_playwright() as playwright:
        browser = getattr(playwright, name).launch(executable_path=executable, args=[*arguments, *extra])
        yield browser
        browser.close()


def record_requests(target):
    """Collect the HTTP request URLs of a page or context. In-page blob URLs are left out."""
    requests = []
    target.on("request", lambda request: requests.append(request.url)
              if urlsplit(request.url).scheme in {"http", "https"} else None)
    return requests


def record_errors(page):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    return errors


def load_photo(page, archive, name, mime_type="image/jpeg"):
    page.locator("#photo-input").set_input_files({
        "name": name, "mimeType": mime_type, "buffer": archive.read(name),
    })


def photo_file(image, name="photo.png", file_format="PNG", **options):
    """A drawn picture as a file for a photo input."""
    with BytesIO() as stream:
        image.save(stream, file_format, **options)
        return {"name": name, "mimeType": f"image/{file_format.lower()}", "buffer": stream.getvalue()}


def canvas_camera(width, height, paint, interval=35):
    """Script that replaces the camera with a canvas. `paint` runs for every frame and draws on `drawing`."""
    return """
        navigator.mediaDevices.getUserMedia = async ({video}) => {
            window.requestedVideo = video;
            const canvas = document.createElement("canvas");
            [canvas.width, canvas.height] = [%d, %d];
            const drawing = canvas.getContext("2d");
            const paint = () => { %s };
            paint();
            const stream = canvas.captureStream(30);
            const timer = setInterval(() => {
                if (stream.getVideoTracks()[0].readyState === "ended") clearInterval(timer);
                else paint();
            }, %d);
            return stream;
        };
    """ % (width, height, paint, interval)


def simulated_detector(answers="{}"):
    """Script that replaces the detection worker, so that the app runs its real guidance on chosen results.

    `answers` is a JavaScript object with a function for each message type to answer differently: "frame" returns
    parts of a result, "compare" returns the sides, "blur" its value, "faces" the faces and "facePoints" the score and
    points of one, "matte" the outline, "people" the same for people and "tap" for what is at a point. All get the message. Answers wait `detectorDelay` milliseconds.
    """
    return """
        window.detectorDelay = 0;
        window.openWorkers = 0;
        window.createdWorkers = 0;
        window.Worker = class extends EventTarget {
            constructor() {
                super();
                window.openWorkers += 1;
                window.createdWorkers += 1;
            }
            postMessage(message) {
                const answers = {frame: () => ({}), compare: () => null, blur: () => null, matte: () => null, people: () => null, tap: () => new Uint8ClampedArray(262144), faces: () => [], facePoints: () => ({score: -9, points: []}), ...(%s)};
                const respond = {
                    init: () => ({type: "ready"}),
                    compare: () => ({type: "compared", sides: answers.compare(message)}),
                    blur: () => ({type: "blur", blur: answers.blur(message)}),
                    matte: () => ({type: "matte", matte: answers.matte(message)}),
                    people: () => ({type: "people", matte: answers.people(message)}),
                    tap: () => ({type: "tap", matte: answers.tap(message)}),
                    faces: () => ({type: "faces", faces: answers.faces(message)}),
                    facePoints: () => ({type: "facePoints", ...answers.facePoints(message)}),
                    frame: () => ({type: "result", subjects: [], guesses: [], faces: [], ...answers.frame(message)}),
                };
                const data = respond[message.type]();
                setTimeout(() => {
                    if (!this.closed) this.dispatchEvent(new MessageEvent("message", {data}));
                }, message.type === "init" ? 0 : window.detectorDelay);
            }
            terminate() {
                if (!this.closed) window.openWorkers -= 1;
                this.closed = true;
            }
        };
    """ % answers


def start_camera(page):
    page.locator("#camera-start").click()
    expect(page.locator("#shutter")).to_be_enabled()


def open_tool(page, name):
    page.locator("#tool-tabs").get_by_role("button", name=name, exact=True).click()


def open_camera(page):
    """Open the camera view, leaving the editor first when it fills the screen."""
    back = page.get_by_role("button", name="トップに戻る")
    if back.is_visible():
        back.click()
    if page.locator("#start-camera").is_visible():
        # The button on the start page also starts the camera. Links to #camera stop at the settings.
        page.evaluate("showView('camera')")
    else:
        page.get_by_role("button", name="カメラで撮る", exact=True).click()


def open_exposure(page):
    """Show the live controls with the brightness slider open."""
    page.evaluate("showCameraControls()")
    if not page.locator("#exposure-tool").is_visible():
        page.locator("#exposure-open").click()


def set_camera_option(page, label, enabled):
    """Turn one camera option on or off in the settings sheet."""
    if page.locator("#camera-view.camera-live").count():
        page.evaluate("showCameraControls()")
    page.get_by_role("button", name="詳細設定").click()
    sheet = page.get_by_role("dialog", name="詳細設定")
    sheet.get_by_role("switch", name=label).set_checked(enabled)
    sheet.get_by_role("button", name="完了").click()
    expect(sheet).to_be_hidden()


def choose_composition(page, label):
    page.locator("#composition-intents").get_by_text(label, exact=True).click()


def select_format(page, mode):
    if page.locator("#tool-tabs").is_visible():
        open_tool(page, "形")
    choices = page.locator("#output-modes")
    choices.get_by_text("通常の写真" if mode == "original" else "Instagram", exact=True).click()
    if mode != "original":
        choices.get_by_text("ストーリーズ" if mode == "story" else "投稿", exact=True).click()
    if mode in {"feed", "carousel"}:
        choices.get_by_text("1枚" if mode == "feed" else "カルーセル", exact=True).click()


def download(page, label):
    button = page.get_by_role("button", name=label, exact=True)
    # As in saved, writing the pictures can take several seconds.
    expect(button).to_be_enabled(timeout=20_000)
    with page.expect_download() as outcome:
        button.click()
    return outcome.value.path()


def saved(page):
    """The picture that the editor saves now."""
    # Chromium can take several seconds to write a JPEG while nothing on the screen changes.
    expect(page.locator("#save")).to_be_enabled(timeout=20_000)
    with Image.open(download(page, "JPEGを保存")) as photo:
        return photo.convert("RGB")


def set_slider(page, selector, value):
    page.locator(selector).evaluate(
        "(slider, value) => { slider.value = value; slider.dispatchEvent(new Event('input', {bubbles: true})); }", str(value))


def save_shot(page):
    """Save from the screen shown right after a capture, then continue to the editor."""
    path = download(page, "保存")
    page.get_by_role("button", name="調整する").click()
    return path


def check_jpeg(source, size):
    with Image.open(source) as photo:
        assert photo.format == "JPEG" and photo.size == size, (photo.format, photo.size)
        assert not photo.getexif(), "Export contains EXIF"
        assert not ({"exif", "xmp", "comment"} & photo.info.keys()), photo.info.keys()


def detected_face(left, top, height=0.2, turn=0, light=None):
    """A detected face. `turn` moves the nose sideways, as a share of the face width."""
    width = height * 0.8
    points = [(0.3, 0.4), (0.7, 0.4), (0.5 + turn, 0.6), (0.35, 0.8), (0.65, 0.8)]
    return {
        "left": left, "top": top, "width": width, "height": height, "confidence": 0.9,
        "points": [{"x": left + x * width, "y": top + y * height} for x, y in points],
        "light": light or {"face": 140, "around": 120},
    }
