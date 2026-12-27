"""Run the real detector worker offline without camera permission."""
import base64
from pathlib import Path
from urllib.parse import urlsplit

from PIL import Image

from browser_support import open_browser, parse_arguments


FACE_MODEL = "/models/yunet-2026may.onnx"


def verify_photo_detection(page):
    fixtures = Path(__file__).with_name("fixtures") / "composition"
    expected = {
        "full-body.jpg": "person",
        "pizza.jpg": "food",
        "smartphone.jpg": None,  # The back of a dark phone in a hand is still missed.
        "phone-and-laptop.jpg": "phone",
        "partial-phone.jpg": "phone",
        "dog.jpg": "animal",
        "drink-glass.jpg": "drink",
        "potted-rose.jpg": "plant",
        "train.jpg": "vehicle",
        "clock.jpg": "goods",
        "teddy-bear.jpg": "plush",
    }
    for name, target in expected.items():
        result = detect(page, fixtures / name)
        assert result["type"] == "result", (name, result)
        matches = [subject for subject in result["subjects"] if subject["kind"] == (target or "phone")]
        assert bool(matches) == bool(target), (name, target, result)
        assert all(0 <= s["left"] < s["left"] + s["width"] <= 1 for s in matches), (name, matches)
        assert bool(result["faces"]) == (target == "person"), (name, result["faces"])
        for face in result["faces"]:
            right_eye, left_eye, nose, *mouth = face["points"]
            assert max(right_eye["y"], left_eye["y"]) < nose["y"] < min(point["y"] for point in mouth), face
            assert face["top"] < 0.3 and 0 < face["light"]["face"] < 255, face


def start_worker(page):
    ready = page.evaluate("""async () => {
        const worker = new Worker("detector-worker.js", {type: "module"});
        window.detectorFixture = worker;
        window.sendDetectorFixture = (message, transfer = []) => new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error("Detector did not respond")), 30000);
            worker.onmessage = ({data}) => {
                clearTimeout(timeout);
                resolve(data);
            };
            worker.onerror = event => {
                clearTimeout(timeout);
                reject(new Error(event.message || "Detector worker failed"));
            };
            worker.postMessage(message, transfer);
        });
        return window.sendDetectorFixture({type: "init"});
    }""")
    assert ready == {"type": "ready"}, ready


def detect(page, path, finds_faces=True):
    with Image.open(path) as source:
        photo = source.convert("RGBA")
    x, y = (416 - photo.width) // 2, (416 - photo.height) // 2
    frame = Image.new("RGBA", (416, 416), (0, 0, 0, 255))
    frame.paste(photo, (x, y))
    return page.evaluate("""({data, content, findsFaces}) => {
        const {buffer} = Uint8ClampedArray.from(atob(data), ch => ch.charCodeAt(0));
        return window.sendDetectorFixture({type: "frame", buffer, content, findsFaces}, [buffer]);
    }""", {
        "data": base64.b64encode(frame.tobytes()).decode("ascii"),
        "content": {"x": x, "y": y, "width": photo.width, "height": photo.height},
        "findsFaces": finds_faces,
    })


def load_face_model(page, requests):
    """The face model must wait for a person, and detection must go on while it loads."""
    fixtures = Path(__file__).with_name("fixtures") / "composition"
    detect(page, fixtures / "pizza.jpg")
    detect(page, fixtures / "full-body.jpg", finds_faces=False)
    assert not any(url.endswith(FACE_MODEL) for url in requests), requests
    with page.context.expect_event("requestfinished", lambda request: request.url.endswith(FACE_MODEL)):
        assert detect(page, fixtures / "full-body.jpg")["type"] == "result"
    for _ in range(20):
        if detect(page, fixtures / "full-body.jpg")["faces"]:
            return
    raise AssertionError("The face model did not start")


def verify_missing_face_model(browser, url):
    context = browser.new_context()
    context.route("**" + FACE_MODEL, lambda route: route.abort())
    page = context.new_page()
    assert page.goto(url, wait_until="load").ok
    start_worker(page)
    photo = Path(__file__).with_name("fixtures") / "composition" / "full-body.jpg"
    for _ in range(3):
        result = detect(page, photo)
        assert result["type"] == "result" and result["subjects"] and not result["faces"], result
    context.close()


def verify_runtime(browser, url, check_photos):
    context = browser.new_context()
    requests = []

    def record_request(request):
        if urlsplit(request.url).scheme in {"http", "https"}:
            requests.append(request.url)

    context.on("request", record_request)
    page = context.new_page()
    assert page.goto(url, wait_until="load").ok
    start_worker(page)
    if check_photos:
        load_face_model(page, requests)
    requests_before_offline = len(requests)
    context.set_offline(True)
    for fill in (64, 173):
        result = page.evaluate("""fill => {
            const size = 416;
            const pixels = new Uint8ClampedArray(size * size * 4);
            pixels.fill(fill);
            const {buffer} = pixels;
            const content = {x: 0, y: 0, width: size, height: size};
            return window.sendDetectorFixture({type: "frame", buffer, content}, [buffer]);
        }""", fill)
        assert result["type"] == "result" and isinstance(result.get("subjects"), list), result

    if check_photos:
        verify_photo_detection(page)
    assert len(requests) == requests_before_offline, requests[requests_before_offline:]
    assert all(urlsplit(request).netloc == urlsplit(url).netloc for request in requests), requests
    page.evaluate("window.detectorFixture.terminate()")
    context.close()


if __name__ == "__main__":
    args = parse_arguments(__doc__, default_browser="webkit")
    with open_browser(args.browser) as browser:
        verify_runtime(browser, args.url, args.browser == "chromium")
        if args.browser == "chromium":
            verify_missing_face_model(browser, args.url)
    print(f"{args.browser}: real detector initialization and offline inference passed.")
