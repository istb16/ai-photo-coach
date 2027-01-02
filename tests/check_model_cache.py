"""Check that only the first visit downloads the models and runtime, by counting the requests that reach the server."""
from functools import partial
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from threading import Thread

from PIL import Image
from playwright.sync_api import sync_playwright

from browser_support import SOFTWARE_GPU
from check_hosting import CACHED_FILES
from verify_detector_runtime import EVALUATION, detect, find_face_points, measure_blur, start_worker

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from serve import SITE, SiteHandler


# A person needs the face model, and a flower needs the outline model.
PHOTOS = (("faces", EVALUATION.parent / "composition" / "full-body.jpg"), ("outline", EVALUATION / "flower-01.jpg"))

# Improve a tiny gray picture, and resolve with how that ended.
IMPROVE = """(kind) => new Promise((resolve) => {
    const worker = new Worker("detail-worker.js", {type: "module"});
    worker.onmessage = ({data}) => { if (data.type !== "progress") { worker.terminate(); resolve(data.type); } };
    worker.postMessage({kind, buffer: new Uint8Array(32 * 32 * 4).fill(120).buffer, width: 32, height: 32, finer: 1});
})"""

# Use each model of the repairs once, and resolve with how that ended.
REPAIR = """async () => {
    const worker = new Worker("repair-worker.js", {type: "module"});
    const side = 64;
    const picture = () => new Uint8Array(side * side * 4).fill(120).buffer;
    const marks = new Uint8Array(side * side).fill(1, side * 30 + 28, side * 30 + 36).buffer;
    const answers = [];
    for (const message of [{type: "scratches", buffer: new Uint8Array(side * side).buffer}, {type: "fill", buffer: picture(), marks, guided: true},
        {type: "shadow", buffer: new Uint8Array(128 * 128 * 4).buffer, marks: new Uint8Array(128 * 128).fill(1, 8000, 8040).buffer},
        {type: "colors", buffer: picture()}]) {
        answers.push(await new Promise((resolve) => {
            worker.onmessage = ({data}) => resolve(data.type);
            worker.postMessage({...message, width: side, height: side});
        }));
    }
    worker.terminate();
    return answers;
}"""


def visit(playwright, profile, url):
    """Open the browser, use every model once, and close the browser again."""
    context = playwright.chromium.launch_persistent_context(profile, executable_path=os.environ.get("CHROMIUM_PATH"), args=SOFTWARE_GPU)
    page = context.new_page()
    assert page.goto(url, wait_until="load").ok
    start_worker(page)
    for answer, photo in PHOTOS:
        assert any(detect(page, photo, outline={"clear": True}).get(answer) for _ in range(40)), f"No {answer}"
    assert find_face_points(page, PHOTOS[0][1])["type"] == "facePoints"
    pixels = f"new Uint8ClampedArray({416 * 416 * 4}).buffer"
    people = page.evaluate(f"window.sendDetectorFixture({{type: 'people', buffer: {pixels}, content: {{x: 0, y: 0, width: 416, height: 416}}}}, [])")
    assert people["matte"], people
    pixels = f"new Uint8ClampedArray({512 * 512 * 4}).buffer"
    tapped = page.evaluate(f"window.sendDetectorFixture({{type: 'tap', buffer: {pixels}, point: {{x: 0.5, y: 0.5}}}}, [])")
    assert tapped["matte"], tapped
    with Image.open(PHOTOS[0][1]) as photo:
        assert measure_blur(page, photo)["blur"] is not None
    for kind in ("clean", "finer"):
        assert page.evaluate(IMPROVE, kind) == "done", kind
    assert page.evaluate(REPAIR) == ["done"] * 4
    context.close()


def main():
    requested = []

    class RecordingHandler(SiteHandler):
        def log_request(self, *_):
            requested.append(self.path)

    with ThreadingHTTPServer(("127.0.0.1", 0), partial(RecordingHandler, directory=SITE)) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        with TemporaryDirectory() as profile, sync_playwright() as playwright:
            url = f"http://127.0.0.1:{server.server_port}/"
            visit(playwright, profile, url)
            assert set(CACHED_FILES) <= set(requested), set(CACHED_FILES) - set(requested)
            requested.clear()
            visit(playwright, profile, url)
        server.shutdown()
    assert "/detector-worker.js" in requested, "Scripts must be checked again on every visit"
    assert not set(CACHED_FILES) & set(requested), set(CACHED_FILES) & set(requested)


if __name__ == "__main__":
    main()
    print("Passed: the second visit loads the models and runtime from the browser's cache.")
