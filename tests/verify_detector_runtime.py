"""Run the real detector worker offline without camera permission."""
import base64
from pathlib import Path
from urllib.parse import urlsplit

from PIL import Image

from browser_support import open_browser, parse_arguments


def verify_photo_detection(page):
    fixtures = Path(__file__).with_name("fixtures") / "composition"
    expected = {
        "full-body.jpg": "person",
        "pizza.jpg": "food",
        "smartphone.jpg": "phone",
        "phone-and-laptop.jpg": "phone",
        "partial-phone.jpg": None,
        "dog.jpg": "animal",
        "drink-glass.jpg": "drink",
        "potted-rose.jpg": "plant",
        "train.jpg": "vehicle",
        "clock.jpg": "goods",
        "teddy-bear.jpg": "plush",
    }
    for name, target in expected.items():
        with Image.open(fixtures / name) as source:
            photo = source.convert("RGBA")
        x, y = (416 - photo.width) // 2, (416 - photo.height) // 2
        frame = Image.new("RGBA", (416, 416), (0, 0, 0, 255))
        frame.paste(photo, (x, y))
        result = page.evaluate("""({data, content}) => {
            const {buffer} = Uint8ClampedArray.from(atob(data), ch => ch.charCodeAt(0));
            return window.sendDetectorFixture({type: "frame", buffer, content}, [buffer]);
        }""", {
            "data": base64.b64encode(frame.tobytes()).decode("ascii"),
            "content": {"x": x, "y": y, "width": photo.width, "height": photo.height},
        })
        assert result["type"] == "result", (name, result)
        matches = [subject for subject in result["subjects"] if subject["kind"] == (target or "phone")]
        assert bool(matches) == bool(target), (name, target, result)
        assert all(0 <= s["left"] < s["left"] + s["width"] <= 1 for s in matches), (name, matches)


def verify_runtime(browser, url, check_photos):
    context = browser.new_context()
    requests = []

    def record_request(request):
        if urlsplit(request.url).scheme in {"http", "https"}:
            requests.append(request.url)

    context.on("request", record_request)
    page = context.new_page()
    assert page.goto(url, wait_until="load").ok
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
    print(f"{args.browser}: real detector initialization and offline inference passed.")
