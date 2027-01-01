"""Run the real detector worker offline without camera permission."""
import base64
import json
from pathlib import Path
from urllib.parse import urlsplit

from PIL import Image, ImageChops

from browser_support import open_browser, parse_arguments, record_requests


FACE_MODEL = "/models/faces.74756f64.onnx"
NEAR_FACE_MODEL = "/models/near-faces.797e96b2.onnx"
OUTLINE_MODEL = "/models/outline.2b758f9a.onnx"
POINTS_MODEL = "/models/face-points.a4efef24.onnx"
BLUR_MODEL = "/models/blur.df3361c8.onnx"
EVALUATION = Path(__file__).with_name("fixtures") / "evaluation"
# Photos in which the detector finds no known kind, but one thing stands out.
OUTLINED_PHOTOS = ("flower-01.jpg", "phone-02.jpg")
# Full dishes, framed as one subject instead of by their toppings.
WHOLE_DISHES = ("food-03.jpg", "food-12.jpg")
# Flowers that COCO takes for food or an animal, but the added part of the model finds. In the second photo, it wrongly
# counts the butterfly on the flower as the plant.
LOOKALIKES = ("flower-03.jpg", "flower-06.jpg")
# Small things that COCO has no class for.
ADDED_GOODS = ("object-07.jpg", "object-09.jpg", "object-10.jpg")
# Dishes that also need their outline, with the place of the whole plate. The labels only mark the food on it.
OUTLINED_DISHES = {"food-06.jpg": (0.02, 0.18, 0.98, 0.88), "food-10.jpg": (0.09, 0, 1, 1)}


def verify_photo_detection(page):
    fixtures = Path(__file__).with_name("fixtures") / "composition"
    expected = {
        "full-body.jpg": "person",
        "pizza.jpg": "food",
        "smartphone.jpg": "phone",  # The back of a dark phone in a hand.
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
        matches = [subject for subject in result["subjects"] if subject["kind"] == target]
        assert matches, (name, target, result)
        assert all(0 <= s["left"] < s["left"] + s["width"] <= 1 for s in matches), (name, matches)
        assert bool(result["faces"]) == (target == "person"), (name, result["faces"])
        for face in result["faces"]:
            right_eye, left_eye, nose, *mouth = face["points"]
            assert max(right_eye["y"], left_eye["y"]) < nose["y"] < min(point["y"] for point in mouth), face
            assert face["top"] < 0.3 and 0 < face["light"]["face"] < 255, face


def verify_plush_toys(page):
    """Plush mode finds a toy, and frames neither the people nor the food around it."""
    fixtures = Path(__file__).with_name("fixtures") / "composition"
    for path in (fixtures / "teddy-bear.jpg", EVALUATION / "plush-01.jpg"):
        toys = detect(page, path, finds_plush=True)["subjects"]
        assert toys and {toy["kind"] for toy in toys} == {"plush"}, (path.name, toys)
    for name in ("full-body.jpg", "pizza.jpg"):
        assert not detect(page, fixtures / name, finds_plush=True)["subjects"], name


def verify_whole_dishes(page, boxes):
    for name, box in boxes.items():
        foods = [subject for subject in detect(page, EVALUATION / name)["subjects"] if subject["kind"] == "food"]
        assert len(foods) == 1, (name, foods)
        [dish] = foods
        found = (dish["left"], dish["top"], dish["left"] + dish["width"], dish["top"] + dish["height"])
        assert all(abs(first - second) < 0.12 for first, second in zip(found, box)), (name, found)


def verify_lookalikes(page):
    for name in LOOKALIKES:
        result = detect(page, EVALUATION / name)
        assert result["type"] == "result", (name, result)
        assert [subject["kind"] for subject in result["subjects"]] == ["plant"], (name, result)
    # With food chosen, whatever looks like food counts.
    subjects = detect(page, EVALUATION / "flower-03.jpg", finds_food=True)["subjects"]
    assert subjects and all(subject["kind"] == "food" for subject in subjects), subjects


def verify_added_goods(page, boxes):
    for name in ADDED_GOODS:
        [subject] = detect(page, EVALUATION / name)["subjects"]
        found = (subject["left"], subject["top"], subject["left"] + subject["width"], subject["top"] + subject["height"])
        assert subject["kind"] == "goods", (name, subject)
        assert all(abs(first - second) < 0.12 for first, second in zip(found, boxes[name])), (name, found)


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


def detect(page, path, finds_faces=True, outline=None, finds_food=False, finds_plush=False, waits=False):
    with Image.open(path) as source:
        photo = source.convert("RGBA")
    photo.thumbnail((416, 416))
    x, y = (416 - photo.width) // 2, (416 - photo.height) // 2
    frame = Image.new("RGBA", (416, 416), (0, 0, 0, 255))
    frame.paste(photo, (x, y))
    return page.evaluate("""async ({data, content, outline, ...finds}) => {
        const {buffer} = Uint8ClampedArray.from(atob(data), ch => ch.charCodeAt(0));
        const answer = await window.sendDetectorFixture({type: "frame", buffer, content, outline, ...finds}, [buffer]);
        return {...answer, outlineChecked: answer.outline !== undefined};
    }""", {
        "data": base64.b64encode(frame.tobytes()).decode("ascii"),
        "content": {"x": x, "y": y, "width": photo.width, "height": photo.height},
        "findsFaces": finds_faces,
        "findsFood": finds_food,
        "findsPlush": finds_plush,
        "outline": outline,
        "waitsForModels": waits,
    })


def load_face_model(page, requests):
    """The face model must wait for a person, and detection must go on while it loads."""
    fixtures = Path(__file__).with_name("fixtures") / "composition"
    detect(page, fixtures / "pizza.jpg")
    detect(page, fixtures / "full-body.jpg", finds_faces=False)
    assert not any(url.endswith((FACE_MODEL, NEAR_FACE_MODEL)) for url in requests), requests
    with page.context.expect_event("requestfinished", lambda request: request.url.endswith(FACE_MODEL)):
        assert detect(page, fixtures / "full-body.jpg")["type"] == "result"
    for _ in range(20):
        if detect(page, fixtures / "full-body.jpg")["faces"]:
            return
    raise AssertionError("The face model did not start")


def load_outline_model(page, requests, photo, outline):
    """The outline model must wait for a subject it is needed for."""
    detect(page, EVALUATION.parent / "composition" / "dog.jpg", outline={"clear": True})
    assert not any(url.endswith(OUTLINE_MODEL) for url in requests), requests
    for _ in range(40):
        result = detect(page, photo, outline=outline)
        assert result["type"] == "result", result
        if result["outlineChecked"]:
            return result
    raise AssertionError("The outline model did not start")


def check_outline(outline, box):
    left, top, right, bottom = box
    found = [outline["left"], outline["top"], outline["left"] + outline["width"], outline["top"] + outline["height"]]
    assert all(abs(first - second) < 0.12 for first, second in zip(found, (left, top, right, bottom))), (found, box)
    assert found[0] <= outline["point"]["x"] <= found[2] and found[1] <= outline["point"]["y"] <= found[3], outline


def compare(page, path, subject):
    with Image.open(path) as source:
        photo = source.convert("RGBA")
    photo = photo.resize((416, 416))
    return page.evaluate("""({data, subject}) => {
        const {buffer} = Uint8ClampedArray.from(atob(data), ch => ch.charCodeAt(0));
        const content = {x: 0, y: 0, width: 416, height: 416};
        return window.sendDetectorFixture({type: "compare", buffer, content, subject, waitsForModels: true}, [buffer]);
    }""", {"data": base64.b64encode(photo.tobytes()).decode("ascii"), "subject": subject})


def verify_outlines(browser, url):
    labels = {label["file"]: label["box"] for label in json.loads((EVALUATION / "labels.json").read_text())}
    context = browser.new_context()
    requests = record_requests(context)
    page = context.new_page()
    assert page.goto(url, wait_until="load").ok
    start_worker(page)
    first, *others = OUTLINED_PHOTOS
    load_outline_model(page, requests, EVALUATION / first, {"clear": True})
    for name in (first, *others):
        result = detect(page, EVALUATION / name, outline={"clear": True})
        assert not result["subjects"] and result["outline"], (name, result)
        check_outline(result["outline"], labels[name])
    verify_whole_dishes(page, OUTLINED_DISHES)
    # Other known kinds need no outline, and a person is not an object to photograph.
    person = EVALUATION.parent / "composition" / "full-body.jpg"
    assert not detect(page, person, outline={"clear": True})["outlineChecked"]
    result = detect(page, person, outline={"besides": ["goods"]})
    assert result["outlineChecked"] and result["outline"] is None, result

    # A subject in front of its surroundings: both sides are measured, along a clear outline.
    left, top, right, bottom = labels[first]
    answer = compare(page, EVALUATION / first, {"left": left, "top": top, "width": right - left, "height": bottom - top})
    assert answer["type"] == "compared" and answer["sides"]["unclear"] < 0.5, answer
    assert all(answer["sides"][part] is not None for part in ("lightest", "around", "edgeGap", "alikeInside", "alikeAround", "unevenInside", "unevenAround")), answer

    # A chosen subject needs only its outline, and no known kinds.
    start_worker(page)
    left, top, right, bottom = labels[first]
    point = {"x": (left + right) / 2, "y": (top + bottom) / 2}
    for _ in range(40):
        result = detect(page, EVALUATION / first, outline={"point": point})
        if result.get("outline"):
            break
    check_outline(result["outline"], labels[first])
    assert not result["subjects"], result
    context.close()

    context = browser.new_context()
    context.route("**" + OUTLINE_MODEL, lambda route: route.abort())
    page = context.new_page()
    assert page.goto(url, wait_until="load").ok
    start_worker(page)
    for _ in range(3):
        result = detect(page, EVALUATION / first, outline={"clear": True})
        assert result["type"] == "result" and not result["outlineChecked"], result
    # Null tells the app to decide by the frame alone.
    whole = {"left": 0.25, "top": 0.25, "width": 0.5, "height": 0.5}
    assert compare(page, EVALUATION / first, whole) == {"type": "compared", "sides": None}
    # Without the outline model, the food on a dish is still found.
    assert any(subject["kind"] == "food" for subject in detect(page, EVALUATION / "food-06.jpg")["subjects"])
    context.close()


def measure_blur(page, photo):
    luma = photo.convert("L")
    return page.evaluate("""({data, width, height}) => {
        const luma = Float32Array.from(atob(data), ch => ch.charCodeAt(0));
        return window.sendDetectorFixture({type: "blur", luma, width, height}, [luma.buffer]);
    }""", {"data": base64.b64encode(luma.tobytes()).decode("ascii"), "width": luma.width, "height": luma.height})


def verify_blur(browser, url):
    """A dark photo and the same photo taken while the camera moved."""
    with Image.open(EVALUATION.parent / "composition" / "train.jpg") as source:
        still = source.convert("RGB").point(lambda value: round(value * 0.4))
    shaken = still
    for step in range(1, 12):
        shaken = Image.blend(shaken, ImageChops.offset(still, step, step // 3), 1 / (step + 1))
    context = browser.new_context()
    requests = record_requests(context)
    page = context.new_page()
    assert page.goto(url, wait_until="load").ok
    start_worker(page)
    assert not any(urlsplit(request).path == BLUR_MODEL for request in requests), requests
    values = [measure_blur(page, photo) for photo in (still, shaken)]
    assert [value["type"] for value in values] == ["blur", "blur"], values
    assert values[0]["blur"] < 0 < values[1]["blur"], values
    for unclear in (Image.new("L", (1024, 768), 20), still.resize((200, 100))):
        assert measure_blur(page, unclear) == {"type": "blur", "blur": None}, unclear.size
    context.close()

    context = browser.new_context()
    context.route("**" + BLUR_MODEL, lambda route: route.abort())
    page = context.new_page()
    assert page.goto(url, wait_until="load").ok
    start_worker(page)
    assert measure_blur(page, shaken) == {"type": "blur", "blur": None}
    context.close()


def find_face_points(page, path, box=None):
    """Ask for the points on the face in one [left, top, right, bottom] part of a photo."""
    with Image.open(path) as source:
        face = source.convert("RGBA").crop(box or (0, 0, *source.size)).resize((256, 256))
    return page.evaluate("""data => {
        const {buffer} = Uint8ClampedArray.from(atob(data), ch => ch.charCodeAt(0));
        return window.sendDetectorFixture({type: "facePoints", buffer}, [buffer]);
    }""", base64.b64encode(face.tobytes()).decode("ascii"))


def verify_face_points(browser, url):
    """The points of a face load only when asked for, and a picture without a face gets a low score."""
    context = browser.new_context()
    requests = record_requests(context)
    page = context.new_page()
    assert page.goto(url, wait_until="load").ok
    start_worker(page)
    fixtures = EVALUATION.parent / "composition"
    detect(page, fixtures / "full-body.jpg")
    assert not any(urlsplit(request).path == POINTS_MODEL for request in requests), requests
    with Image.open(fixtures / "full-body.jpg") as photo:
        # The face model may still be loading after the first picture.
        [face] = detect(page, fixtures / "full-body.jpg", waits=True)["faces"]
        width, height = photo.size
    x, y = (face["left"] + face["width"] / 2) * width, (face["top"] + face["height"] / 2) * height
    reach = 0.75 * max(face["width"] * width, face["height"] * height)
    found = find_face_points(page, fixtures / "full-body.jpg", [round(edge) for edge in (x - reach, y - reach, x + reach, y + reach)])
    assert found["score"] > 0 and len(found["points"]) == 478, found["score"]
    top, right_eye, left_eye, chin = (found["points"][index] for index in (10, 33, 263, 152))
    assert top["y"] < right_eye["y"] < chin["y"] and right_eye["x"] < left_eye["x"], (top, right_eye, left_eye, chin)
    assert find_face_points(page, fixtures / "pizza.jpg")["score"] < 0
    context.close()

    context = browser.new_context()
    context.route("**" + POINTS_MODEL, lambda route: route.abort())
    page = context.new_page()
    assert page.goto(url, wait_until="load").ok
    start_worker(page)
    assert find_face_points(page, fixtures / "full-body.jpg") == {"type": "unavailable"}
    context.close()


def find_faces(page, photo):
    """Look for faces the way that correcting them does."""
    scale = 416 / max(photo.size)
    photo = photo.resize([round(side * scale) for side in photo.size])
    frame = Image.new("RGBA", (416, 416), (0, 0, 0, 255))
    frame.paste(photo, (0, 0))
    answer = page.evaluate("""({data, content}) => {
        const {buffer} = Uint8ClampedArray.from(atob(data), ch => ch.charCodeAt(0));
        return window.sendDetectorFixture({type: "faces", buffer, content}, [buffer]);
    }""", {"data": base64.b64encode(frame.tobytes()).decode("ascii"),
           "content": {"x": 0, "y": 0, "width": photo.width, "height": photo.height}})
    assert answer["faces"], answer
    return answer["faces"]


def verify_filling_face(page):
    """A face that reaches past the edges of the photo is found as surely as one with space around it."""
    with Image.open(EVALUATION.parent / "composition" / "full-body.jpg") as source:
        photo = source.convert("RGBA")
    [face] = find_faces(page, photo)
    x, y = (face["left"] + face["width"] / 2) * photo.width, (face["top"] + face["height"] / 2) * photo.height
    reach = face["height"] * photo.height / 2.2
    [closer] = find_faces(page, photo.crop([round(edge) for edge in (x - reach, y - reach, x + reach, y + reach)]))
    assert closer["height"] > 0.9 and closer["confidence"] > 0.8, closer


def verify_sideways_faces(page):
    """Correcting faces finds one in a photo on either side, and in the right place."""
    with Image.open(EVALUATION.parent / "composition" / "full-body.jpg") as source:
        photo = source.convert("RGBA")
    places = {}
    for turn in (0, 90, 270):
        nose = find_faces(page, photo.rotate(turn, expand=True))[0]["points"][2]
        places[turn] = (nose["x"], nose["y"])
    x, y = places[0]
    for turn, expected in ((90, (y, 1 - x)), (270, (1 - y, x))):
        assert all(abs(a - b) < 0.03 for a, b in zip(places[turn], expected)), (turn, places)


def verify_matte(browser, url):
    """The background blur keeps the detected animals and leaves the grass around them."""
    page = browser.new_page()
    assert page.goto(url, wait_until="load").ok
    photo = base64.b64encode((EVALUATION / "animal-07.jpg").read_bytes()).decode("ascii")
    inside, outside = page.evaluate("""async data => {
        const image = new Image();
        image.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), ch => ch.charCodeAt(0))]));
        await image.decode();
        const detector = createPhotoDetector();
        const outline = await backgroundOutline.find(image, detector);
        detector.close();
        const pixels = outline.getContext("2d").getImageData(0, 0, outline.width, outline.height).data;
        const at = (x, y) => pixels[4 * (Math.floor(y * outline.height) * outline.width + Math.floor(x * outline.width)) + 3];
        return [[at(0.75, 0.35), at(0.4, 0.75)], [at(0.2, 0.3), at(0.1, 0.95), at(0.95, 0.5)]];
    }""", photo)
    assert min(inside) > 230 and max(outside) < 25, (inside, outside)
    # The model for people, on a person in full, and on a photo without one.
    shares = page.evaluate("""async photos => {
        const detector = createPhotoDetector();
        await detector.start({only: "faces"});
        const shares = [];
        for (const data of photos) {
            const image = new Image();
            image.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), ch => ch.charCodeAt(0))]));
            await image.decode();
            const matte = await detector.peopleMatte(image, [0, 0, image.naturalWidth, image.naturalHeight]);
            shares.push(matte.filter(value => value > 128).length / matte.length);
        }
        detector.close();
        return shares;
    }""", [base64.b64encode((EVALUATION.parent / "composition" / name).read_bytes()).decode("ascii") for name in ("full-body.jpg", "pizza.jpg")])
    assert shares[0] > 0.05 and shares[1] < 0.02, shares
    # The model for taps, on that subject, and on the background beside it.
    inside, outside = page.evaluate("""async data => {
        const image = new Image();
        image.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), ch => ch.charCodeAt(0))]));
        await image.decode();
        const detector = createPhotoDetector();
        await detector.start({only: "tap"});
        const outline = await backgroundOutline.findAt(image, {x: 0.75, y: 0.35}, detector);
        detector.close();
        const pixels = outline.getContext("2d").getImageData(0, 0, outline.width, outline.height).data;
        const at = (x, y) => pixels[4 * (Math.floor(y * outline.height) * outline.width + Math.floor(x * outline.width)) + 3];
        return [[at(0.75, 0.35), at(0.4, 0.75)], [at(0.2, 0.3), at(0.1, 0.95), at(0.95, 0.5)]];
    }""", photo)
    assert min(inside) > 230 and max(outside) < 25, (inside, outside)
    page.close()


def verify_slow_outlines(browser, url):
    """Only the camera gives up on outlines that take long. For a saved photo, every look counts."""
    page = browser.new_page()

    def make_slow(route):
        response = route.fetch()
        script = response.text()
        assert "slowestOutline = 1500" in script
        route.fulfill(response=response, body=script.replace("slowestOutline = 1500", "slowestOutline = -1"))

    page.route("**/detector-worker.js", make_slow)
    assert page.goto(url, wait_until="load").ok
    looks = page.evaluate("""async () => {
        const detector = createPhotoDetector();
        await detector.start();
        const looks = [];
        for (let i = 0; i < 5; i += 1) looks.push(Boolean(await detector.matte(createCanvas(320, 320), [0, 0, 320, 320])));
        detector.close();
        return looks;
    }""")
    assert all(looks), looks
    page.close()


def verify_missing_face_model(browser, url, missing):
    context = browser.new_context()
    context.route("**" + missing, lambda route: route.abort())
    page = context.new_page()
    assert page.goto(url, wait_until="load").ok
    start_worker(page)
    photo = Path(__file__).with_name("fixtures") / "composition" / "full-body.jpg"
    for _ in range(3):
        result = detect(page, photo)
        assert result["type"] == "result" and result["subjects"] and not result["faces"], result
    context.close()


def put_before(script):
    """Route handler that runs `script` ahead of the requested one."""
    def handle(route):
        response = route.fetch()
        route.fulfill(response=response, body=script + response.text())
    return handle


def verify_threads(browser, url):
    """The models use a second CPU core, and go on with one when the browser cannot start another thread."""
    photo = EVALUATION.parent / "composition" / "dog.jpg"
    count_threads = """
        self.addEventListener("message", ({data}) => { if (data.type === "threads") self.postMessage(threads); });
        let threads = 1;
        self.Worker = class extends self.Worker {
            constructor(...args) {
                super(...args);
                threads += 1;
            }
        };
    """
    no_threads = "self.Worker = class { constructor() { throw new Error('No threads'); } };"
    found = []
    for script in (count_threads, no_threads):
        context = browser.new_context()
        context.route("**/detector-worker.js", put_before(script))
        page = context.new_page()
        assert page.goto(url, wait_until="load").ok
        assert page.evaluate("crossOriginIsolated && navigator.hardwareConcurrency > 1"), "This browser has no threads"
        start_worker(page)
        found.append(detect(page, photo)["subjects"])
        if script is count_threads:
            assert page.evaluate("window.sendDetectorFixture({type: 'threads'})") == 2
        context.close()
    assert found[0] and found[0] == found[1], found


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
        verify_filling_face(page)
        verify_sideways_faces(page)
        labels = {label["file"]: label["box"] for label in json.loads((EVALUATION / "labels.json").read_text())}
        verify_whole_dishes(page, {name: labels[name] for name in WHOLE_DISHES})
        verify_lookalikes(page)
        verify_added_goods(page, labels)
        verify_plush_toys(page)
    assert len(requests) == requests_before_offline, requests[requests_before_offline:]
    assert all(urlsplit(request).netloc == urlsplit(url).netloc for request in requests), requests
    page.evaluate("window.detectorFixture.terminate()")
    context.close()


if __name__ == "__main__":
    args = parse_arguments(__doc__, default_browser="webkit")
    with open_browser(args.browser) as browser:
        verify_runtime(browser, args.url, args.browser == "chromium")
        verify_blur(browser, args.url)
        verify_threads(browser, args.url)
        if args.browser == "chromium":
            for missing in (FACE_MODEL, NEAR_FACE_MODEL):
                verify_missing_face_model(browser, args.url, missing)
            verify_face_points(browser, args.url)
            verify_outlines(browser, args.url)
            verify_matte(browser, args.url)
            verify_slow_outlines(browser, args.url)
    print(f"{args.browser}: real detector initialization and offline inference passed.")
